import { z } from 'zod';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import type { Logger } from '../lib/logger.js';
import { IndexerError, type IndexerService } from '../indexers/service.js';

/** How often the background sweep re-checks every enabled indexer (hourly to spare API quotas and browser runs). */
export const INDEXER_HEALTH_INTERVAL_MS = 60 * 60 * 1000;

/**
 * When a failed check is repeated ahead of the next sweep, so a brief
 * timeout doesn't mark an indexer unhealthy for the whole hour. Bounded: a
 * dead or rate-limited indexer costs two extra probes per sweep, no more.
 */
export const INDEXER_RECHECK_DELAYS_MS = [5 * 60 * 1000, 20 * 60 * 1000] as const;

/** Outcomes younger than this are not re-probed at boot. */
export const INDEXER_BOOT_CHECK_MIN_AGE_MS = 5 * 60 * 1000;

/** indexer.health job payload; the scheduled sweep carries an empty object. */
export const INDEXER_HEALTH_JOB_DATA = z.strictObject({
  /** Check only this indexer: after a save, or to repeat a failed check. */
  indexerId: z.uuid().optional(),
  /** How many times this failure has been re-checked already. */
  rechecks: z.int().min(0).optional(),
  /** Skip indexers whose last outcome is younger than this. */
  minAgeMs: z.int().min(0).optional(),
});
export type IndexerHealthJobData = z.infer<typeof INDEXER_HEALTH_JOB_DATA>;

const EPHEMERAL_JOB = { removeOnComplete: true, removeOnFail: true };

/**
 * The check requested on every boot. The delay lets a sweep the scheduler
 * starts at boot go first, and the minimum age then skips what it just
 * checked; together they also keep a crash loop from draining API quotas.
 */
export const INDEXER_BOOT_CHECK_JOB = {
  data: { minAgeMs: INDEXER_BOOT_CHECK_MIN_AGE_MS } satisfies IndexerHealthJobData,
  opts: {
    delay: 30 * 1000,
    deduplication: { id: 'indexer-health-boot' },
    ...EPHEMERAL_JOB,
  },
};

export interface IndexerHealthSweepResult {
  checked: number;
  unhealthy: number;
  /** Indexers whose check threw (missing credential, tampered data, ...). */
  errors: number;
}

export interface IndexerHealthCheckOptions {
  /** Check only this indexer. */
  indexerId?: string;
  /** Skip indexers whose last outcome is younger than this. */
  minAgeMs?: number;
  /** Told about every indexer whose probe came back unhealthy. */
  onUnhealthy?: (indexerId: string) => Promise<void>;
}

/** An unparsable or future timestamp counts as old: checking is the safe side. */
function checkedWithin(checkedAt: string | undefined, ageMs: number): boolean {
  const age = Date.now() - Date.parse(checkedAt ?? '');
  return age >= 0 && age < ageMs;
}

/**
 * Probes every enabled indexer; service.test() persists each outcome so the
 * sweep and the UI share one source of truth (issue #79). One bad indexer
 * never aborts the sweep. Logs carry only ids and static codes — probe
 * errors are mapped inside the service and never echo URLs or keys.
 */
export async function runIndexerHealthCheck(
  service: Pick<IndexerService, 'list' | 'test'>,
  logger: Pick<Logger, 'warn'>,
  options: IndexerHealthCheckOptions = {},
): Promise<IndexerHealthSweepResult> {
  const { indexerId, minAgeMs = 0, onUnhealthy } = options;
  const indexers = await service.list();
  const result: IndexerHealthSweepResult = { checked: 0, unhealthy: 0, errors: 0 };
  for (const indexer of indexers) {
    if (!indexer.enabled || (indexerId !== undefined && indexer.id !== indexerId)) {
      continue;
    }
    if (checkedWithin(indexer.health?.checkedAt, minAgeMs)) {
      continue;
    }
    try {
      const outcome = await service.test(indexer.id);
      result.checked += 1;
      if (!outcome.ok) {
        result.unhealthy += 1;
        await onUnhealthy?.(indexer.id);
      }
    } catch (error) {
      result.errors += 1;
      logger.warn(
        {
          indexerId: indexer.id,
          code: error instanceof IndexerError ? error.code : 'internal_error',
        },
        'Indexer health check failed',
      );
    }
  }
  return result;
}

/** The indexer.health job: a sweep or a single check, plus its re-checks. */
export async function runIndexerHealthJob(
  payload: unknown,
  service: Pick<IndexerService, 'list' | 'test'>,
  enqueue: (
    data: IndexerHealthJobData,
    opts: { delay: number; deduplication: { id: string } } & typeof EPHEMERAL_JOB,
  ) => Promise<unknown>,
  logger: Pick<Logger, 'warn'>,
): Promise<IndexerHealthSweepResult> {
  const { indexerId, minAgeMs, rechecks = 0 } = INDEXER_HEALTH_JOB_DATA.parse(payload);
  const delay = INDEXER_RECHECK_DELAYS_MS.at(rechecks);
  return runIndexerHealthCheck(service, logger, {
    indexerId,
    minAgeMs,
    onUnhealthy: async (id) => {
      if (delay === undefined) {
        return;
      }
      await enqueue(
        { indexerId: id, rechecks: rechecks + 1 },
        // One pending re-check per indexer and step, however many checks fail.
        {
          delay,
          deduplication: { id: `indexer-recheck-${id}-${rechecks + 1}` },
          ...EPHEMERAL_JOB,
        },
      );
    },
  });
}

/**
 * Requests a check of a just-saved indexer. Never rejects: the indexer is
 * saved by then, and the next sweep covers a check that couldn't be queued.
 */
export function createIndexerCheckTrigger(
  enqueueJob: (
    jobName: JobName,
    data: IndexerHealthJobData,
    opts: typeof EPHEMERAL_JOB,
  ) => Promise<unknown>,
  logger: Pick<Logger, 'warn'>,
): (indexerId: string) => Promise<void> {
  return async (indexerId) => {
    try {
      // Not deduplicated: a check already running may predate this save.
      await enqueueJob(JOB_NAMES.indexerHealth, { indexerId }, EPHEMERAL_JOB);
    } catch {
      logger.warn({ indexerId }, 'Could not queue the health check of a saved indexer');
    }
  };
}
