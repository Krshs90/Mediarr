import { describe, expect, it, vi } from 'vitest';
import {
  INDEXER_HEALTH_INTERVAL_MS,
  runIndexerHealthCheck,
} from './indexer-health.js';
import { IndexerError, type IndexerService } from '../indexers/service.js';

interface FakeServiceOptions {
  indexers?: Array<{ id: string; name: string; enabled?: boolean }>;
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
        health: null,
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

  it('schedules every five minutes', () => {
    expect(INDEXER_HEALTH_INTERVAL_MS).toBe(5 * 60 * 1000);
  });
});