import type { Logger } from '../lib/logger.js';
import { IndexerError, type IndexerService } from '../indexers/service.js';

/** How often the background sweep re-checks every enabled indexer (hourly to spare API quotas and browser runs). */
export const INDEXER_HEALTH_INTERVAL_MS = 60 * 60 * 1000;

export interface IndexerHealthSweepResult {
  checked: number;
  unhealthy: number;
  /** Indexers whose check threw (missing credential, tampered data, ...). */
  errors: number;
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
): Promise<IndexerHealthSweepResult> {
  const indexers = await service.list();
  const result: IndexerHealthSweepResult = { checked: 0, unhealthy: 0, errors: 0 };
  for (const indexer of indexers) {
    if (!indexer.enabled) {
      continue;
    }
    try {
      const outcome = await service.test(indexer.id);
      result.checked += 1;
      if (!outcome.ok) {
        result.unhealthy += 1;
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