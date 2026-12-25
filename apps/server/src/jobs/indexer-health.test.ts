import { describe, expect, it, vi } from 'vitest';
import {
  createIndexerCheckTrigger,
  INDEXER_BOOT_CHECK_JOB,
  INDEXER_BOOT_CHECK_MIN_AGE_MS,
  INDEXER_HEALTH_INTERVAL_MS,
  INDEXER_HEALTH_JOB_DATA,
  INDEXER_RECHECK_DELAYS_MS,
  runIndexerHealthCheck,
  runIndexerHealthJob,
} from './indexer-health.js';
import { IndexerError, type IndexerService } from '../indexers/service.js';

interface FakeServiceOptions {
  indexers?: Array<{ id: string; name: string; enabled?: boolean; checkedAt?: string }>;
  outcomes?: Record<string, { ok: boolean; error?: Error }>;
}

type FakeIndexerService = IndexerService & { probed: string[] };

function fakeService(options: FakeServiceOptions): FakeIndexerService {
  const indexers = options.indexers ?? [];
  const probed: string[] = [];
  return {
    async list() {
      return indexers.map((indexer) => ({
        id: indexer.id,
        name: indexer.name,
        protocol: 'torznab' as const,
        definition: null,
        baseUrl: 'https://example.invalid/api',
        categories: [],
        enabled: indexer.enabled ?? true,
        createdAt: '2026-12-12T00:00:00.000Z',
        health:
          indexer.checkedAt === undefined ? null : { ok: false, checkedAt: indexer.checkedAt },
      }));
    },
    async test(id: string) {
      probed.push(id);
      const outcome = options.outcomes?.[id]; // eslint-disable-line security/detect-object-injection -- fixed test fixture record indexed by indexer id
      if (outcome?.error) {
        throw outcome.error;
      }
      return { ok: outcome?.ok ?? true, name: 'probe-target' };
    },
    // The sweep only uses list + test; the rest would be a bug to call.
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    probed,
  } as unknown as FakeIndexerService;
}

const logger = { warn: vi.fn() };

describe('runIndexerHealthCheck', () => {
  it('sweeps every enabled indexer and counts outcomes', async () => {
    const service = fakeService({
      indexers: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
        { id: 'c', name: 'C' },
      ],
      outcomes: { b: { ok: false } },
    });
    const result = await runIndexerHealthCheck(service, logger);
    expect(result).toEqual({ checked: 3, unhealthy: 1, errors: 0 });
  });

  it('skips disabled indexers without probing them', async () => {
    const service = fakeService({
      indexers: [
        { id: 'a', name: 'A' },
        { id: 'off', name: 'Off', enabled: false },
      ],
    });
    const result = await runIndexerHealthCheck(service, logger);
    expect(result).toEqual({ checked: 1, unhealthy: 0, errors: 0 });
    expect(service.probed).toEqual(['a']);
  });

  it('isolates a throwing indexer and logs a static code', async () => {
    const service = fakeService({
      indexers: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
      ],
      outcomes: { b: { ok: false, error: new IndexerError(503, 'credential_key_required') } },
    });
    const result = await runIndexerHealthCheck(service, logger);
    expect(result).toEqual({ checked: 1, unhealthy: 0, errors: 1 });
    expect(logger.warn).toHaveBeenCalledWith(
      { indexerId: 'b', code: 'credential_key_required' },
      'Indexer health check failed',
    );
  });

  it('labels non-IndexerError throws as internal_error', async () => {
    const service = fakeService({
      indexers: [{ id: 'a', name: 'A' }],
      outcomes: { a: { ok: false, error: new Error('decrypt exploded') } },
    });
    const result = await runIndexerHealthCheck(service, logger);
    expect(result.errors).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(
      { indexerId: 'a', code: 'internal_error' },
      'Indexer health check failed',
    );
  });

  it('handles an empty indexer list', async () => {
    const result = await runIndexerHealthCheck(fakeService({}), logger);
    expect(result).toEqual({ checked: 0, unhealthy: 0, errors: 0 });
  });

  it('schedules once per hour', () => {
    expect(INDEXER_HEALTH_INTERVAL_MS).toBe(60 * 60 * 1000);
  });
});

describe('runIndexerHealthJob', () => {
  const ID_A = '00000000-0000-4000-8000-00000000000a';
  const ID_B = '00000000-0000-4000-8000-00000000000b';
  const indexers = [
    { id: ID_A, name: 'A' },
    { id: ID_B, name: 'B' },
  ];

  it('re-checks a failed indexer with growing delays, then leaves it to the sweep', async () => {
    const service = fakeService({ indexers, outcomes: { [ID_B]: { ok: false } } });
    const enqueue = vi.fn().mockResolvedValue(undefined);

    await runIndexerHealthJob({}, service, enqueue, logger);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenLastCalledWith(
      { indexerId: ID_B, rechecks: 1 },
      expect.objectContaining({ delay: INDEXER_RECHECK_DELAYS_MS[0] }),
    );

    await runIndexerHealthJob(enqueue.mock.lastCall?.[0], service, enqueue, logger);
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenLastCalledWith(
      { indexerId: ID_B, rechecks: 2 },
      expect.objectContaining({ delay: INDEXER_RECHECK_DELAYS_MS[1] }),
    );

    await runIndexerHealthJob(enqueue.mock.lastCall?.[0], service, enqueue, logger);
    expect(enqueue).toHaveBeenCalledTimes(2);
    // The re-checks probed only the failed indexer.
    expect(service.probed).toEqual([ID_A, ID_B, ID_B, ID_B]);
  });

  it('finishes its re-checks before the next sweep', () => {
    const total = INDEXER_RECHECK_DELAYS_MS.reduce((sum, delay) => sum + delay, 0);
    expect(total).toBeLessThan(INDEXER_HEALTH_INTERVAL_MS);
  });

  it('checks nothing for an indexer deleted in the meantime', async () => {
    const service = fakeService({ indexers: [] });
    const result = await runIndexerHealthJob({ indexerId: ID_A }, service, vi.fn(), logger);
    expect(result).toEqual({ checked: 0, unhealthy: 0, errors: 0 });
  });

  it('skips only recently checked indexers at boot', async () => {
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const service = fakeService({
      indexers: [
        { id: 'never', name: 'Never' },
        { id: 'fresh', name: 'Fresh', checkedAt: ago(INDEXER_BOOT_CHECK_MIN_AGE_MS / 2) },
        { id: 'old', name: 'Old', checkedAt: ago(INDEXER_BOOT_CHECK_MIN_AGE_MS * 2) },
        { id: 'future', name: 'Future', checkedAt: ago(-60_000) },
        { id: 'corrupt', name: 'Corrupt', checkedAt: 'not a date' },
      ],
    });
    await runIndexerHealthJob(INDEXER_BOOT_CHECK_JOB.data, service, vi.fn(), logger);
    expect(service.probed).toEqual(['never', 'old', 'future', 'corrupt']);
  });

  it('rejects a malformed payload instead of sweeping everything', async () => {
    const service = fakeService({ indexers });
    await expect(
      runIndexerHealthJob({ indexerId: 'nope' }, service, vi.fn(), logger),
    ).rejects.toThrow();
    expect(service.probed).toEqual([]);
  });
});

describe('createIndexerCheckTrigger', () => {
  const ID = '00000000-0000-4000-8000-00000000000a';

  it('queues a check of the saved indexer', async () => {
    const enqueueJob = vi.fn().mockResolvedValue('1');
    await createIndexerCheckTrigger(enqueueJob, logger)(ID);
    expect(enqueueJob).toHaveBeenCalledWith(
      'indexer.health',
      { indexerId: ID },
      { removeOnComplete: true, removeOnFail: true },
    );
    expect(INDEXER_HEALTH_JOB_DATA.safeParse(enqueueJob.mock.lastCall?.[1]).success).toBe(true);
  });

  it('never fails the save when the queue is unavailable', async () => {
    const enqueueJob = vi.fn().mockRejectedValue(new Error('redis down'));
    await expect(createIndexerCheckTrigger(enqueueJob, logger)(ID)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenLastCalledWith(
      { indexerId: ID },
      'Could not queue the health check of a saved indexer',
    );
  });
});
