import { describe, expect, it, vi } from 'vitest';
import {
  DOWNLOAD_CLIENT_HEALTH_INTERVAL_MS,
  runDownloadClientHealthCheck,
} from './download-client-health.js';
import {
  DownloadClientError,
  type DownloadClientService,
} from '../download-clients/service.js';

interface FakeServiceOptions {
  clients?: Array<{ id: string; name: string }>;
  outcomes?: Record<string, { ok: boolean; error?: Error }>;
}

type FakeDownloadClientService = DownloadClientService & { probed: string[] };

function fakeService(options: FakeServiceOptions): FakeDownloadClientService {
  const clients = options.clients ?? [];
  const probed: string[] = [];
  return {
    async list() {
      return clients.map((client) => ({
        id: client.id,
        name: client.name,
        type: 'transmission' as const,
        url: 'http://transmission.example.org:9091',
        username: null,
        createdAt: '2026-12-18T00:00:00.000Z',
        health: null,
        seedRatioLimit: null,
        seedLimitMinutes: null,
        remotePathMappings: [],
      }));
    },
    async test(id: string) {
      probed.push(id);
      const outcome = options.outcomes?.[id]; // eslint-disable-line security/detect-object-injection -- fixed test fixture record indexed by client id
      if (outcome?.error) {
        throw outcome.error;
      }
      return { ok: outcome?.ok ?? true, version: '4.0.6' };
    },
    // The sweep only uses list + test; the rest would be a bug to call.
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    getDefaults: vi.fn(),
    updateDefaults: vi.fn(),
    testRequest: vi.fn(),
    listTorrents: vi.fn(),
    listTorrentFiles: vi.fn(),
    addTorrent: vi.fn(),
    pauseTorrent: vi.fn(),
    resumeTorrent: vi.fn(),
    removeTorrent: vi.fn(),
    probed,
  } as unknown as FakeDownloadClientService;
}

const logger = { warn: vi.fn() };

describe('runDownloadClientHealthCheck', () => {
  it('sweeps every client and counts outcomes', async () => {
    const service = fakeService({
      clients: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
        { id: 'c', name: 'C' },
      ],
      outcomes: { b: { ok: false } },
    });
    const result = await runDownloadClientHealthCheck(service, logger);
    expect(result).toEqual({ checked: 3, unhealthy: 1, errors: 0 });
  });

  it('isolates a throwing client and logs a static code', async () => {
    const service = fakeService({
      clients: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
      ],
      outcomes: { b: { ok: false, error: new DownloadClientError(503, 'credential_key_required') } },
    });
    const result = await runDownloadClientHealthCheck(service, logger);
    expect(result).toEqual({ checked: 1, unhealthy: 0, errors: 1 });
    expect(logger.warn).toHaveBeenCalledWith(
      { clientId: 'b', code: 'credential_key_required' },
      'Download client health check failed',
    );
  });

  it('labels non-DownloadClientError throws as internal_error', async () => {
    const service = fakeService({
      clients: [{ id: 'a', name: 'A' }],
      outcomes: { a: { ok: false, error: new Error('decrypt exploded') } },
    });
    const result = await runDownloadClientHealthCheck(service, logger);
    expect(result.errors).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(
      { clientId: 'a', code: 'internal_error' },
      'Download client health check failed',
    );
  });

  it('handles an empty client list', async () => {
    const result = await runDownloadClientHealthCheck(fakeService({}), logger);
    expect(result).toEqual({ checked: 0, unhealthy: 0, errors: 0 });
  });

  it('schedules every five minutes', () => {
    expect(DOWNLOAD_CLIENT_HEALTH_INTERVAL_MS).toBe(5 * 60 * 1000);
  });
});