/**
 * Provider registry tests (M17 slice B, #242): per-protocol dispatch,
 * per-provider failure isolation in the fan-out, and unknown-protocol
 * handling in both dispatch paths. Fixtures only — no live indexers (per
 * #77).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { IndexerProtocol } from '@mediarr/shared';
import { encryptSecret } from '../../lib/crypto.js';
import type { HttpFetch } from '../../media-servers/clients.js';
import { createIndexerSearchService } from '../search.js';
import { createIndexerService } from '../service.js';
import type { IndexerRow, IndexerStore } from '../store.js';
import { newznabProvider } from './newznab.js';
import { resolveProvider } from './registry.js';
import { rssProvider } from './rss.js';
import { scraperProvider } from './scraper.js';
import { torznabProvider } from './torznab.js';

const TEST_KEY = '1111111111111111111111111111111111111111111111111111111111111111';

/** Builds a minimal valid RSS feed with the given items. */
function feed(items: { title: string; guid: string; url: string }[]): string {
  const entries = items
    .map(
      (item) =>
        `<item><title>${item.title}</title><guid>${item.guid}</guid>` +
        `<enclosure url="${item.url}" type="application/x-bittorrent"/></item>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>fixture</title>${entries}</channel></rss>`;
}

function createFakeStore(rows: IndexerRow[]): IndexerStore {
  const all = [...rows];
  return {
    async list() {
      return [...all];
    },
    async getById(id) {
      return all.find((row) => row.id === id) ?? null;
    },
    async getByName(name) {
      return all.find((row) => row.name === name) ?? null;
    },
    async insert() {
      throw new Error('unused in registry tests');
    },
    async update() {
      throw new Error('unused in registry tests');
    },
    async remove() {
      throw new Error('unused in registry tests');
    },
    async setHealth(id, health) {
      // The probe path persists outcomes (#79); the fan-out never writes.
      const row = all.find((candidate) => candidate.id === id);
      if (row) {
        row.health = health;
      }
    },
  };
}

function seedRow(overrides: Partial<IndexerRow> = {}): IndexerRow {
  return {
    id: randomUUID(),
    name: 'fixture-indexer',
    protocol: 'torznab',
    definition: null,
    baseUrl: 'https://one.example.org',
    apiKey: encryptSecret(TEST_KEY, 'key-one'),
    categories: [],
    enabled: true,
    createdAt: new Date('2026-12-13T00:00:00Z'),
    health: null,
    ...overrides,
  };
}

interface FakeIndexer {
  baseUrl: string;
  body?: string;
  status?: number;
}

/** Routes fetches by base URL so several indexers can answer one search. */
function routedFetch(indexers: FakeIndexer[], captured?: string[]): HttpFetch {
  return async (url) => {
    captured?.push(url);
    const target = indexers.find((indexer) => url.startsWith(indexer.baseUrl));
    if (!target) {
      throw new Error('unexpected fetch target');
    }
    const status = target.status ?? 200;
    const body = target.body ?? '';
    return {
      status,
      headers: { get: () => null },
      json: async () => ({}),
      text: async () => body,
    };
  };
}

describe('indexer provider registry (M17 slice B, #242)', () => {
  it('resolves a provider per protocol id', () => {
    expect(resolveProvider('torznab')).toBe(torznabProvider);
    expect(resolveProvider('newznab')).toBe(newznabProvider);
    expect(resolveProvider('rss')).toBe(rssProvider);
    // The scraper framework (slice D, #244) landed as one provider.
    expect(resolveProvider('scraper')).toBe(scraperProvider);
    // A protocol whose provider has not landed — callers map the miss.
    expect(resolveProvider('future-protocol')).toBeUndefined();
    expect(resolveProvider('')).toBeUndefined();
  });

  it('dispatches the fan-out per protocol and isolates a failing provider', async () => {
    const captured: string[] = [];
    const broken = seedRow({
      name: 'broken-torznab',
      protocol: 'torznab',
      baseUrl: 'https://broken.example.org',
    });
    const healthy = seedRow({
      name: 'healthy-newznab',
      protocol: 'newznab',
      baseUrl: 'https://healthy.example.org',
      apiKey: encryptSecret(TEST_KEY, 'key-nzb'),
    });
    const service = createIndexerSearchService({
      store: createFakeStore([broken, healthy]),
      credentialKey: TEST_KEY,
      fetchImpl: routedFetch(
        [
          { baseUrl: 'https://broken.example.org', status: 503 },
          {
            baseUrl: 'https://healthy.example.org',
            body: feed([
              { title: 'NZB Release', guid: 'g-nzb', url: 'https://healthy.example/dl/a.nzb' },
            ]),
          },
        ],
        captured,
      ),
    });
    const response = await service.search({ query: 'q', mediaType: 'tv' });
    // The failing provider's row is an error entry; the other provider's
    // results survive — one failing provider never sinks the fan-out.
    expect(response.results.map((release) => release.title)).toEqual(['NZB Release']);
    expect(response.errors).toEqual([{ indexerId: broken.id, code: 'unexpected_status_503' }]);
    // Both providers ran: the failure happened at the wire, not dispatch.
    expect(captured).toHaveLength(2);
  });

  it('maps an unregistered protocol to unsupported_protocol without a request', async () => {
    const captured: string[] = [];
    const ghost = seedRow({
      name: 'ghost',
      // The API/DB enum gates writes; a row like this means corruption —
      // or a protocol whose provider has not landed.
      protocol: 'future-protocol' as IndexerProtocol,
      baseUrl: 'https://ghost.example.org',
    });
    const real = seedRow({ baseUrl: 'https://one.example.org' });
    const service = createIndexerSearchService({
      store: createFakeStore([ghost, real]),
      credentialKey: TEST_KEY,
      fetchImpl: routedFetch(
        [
          {
            baseUrl: 'https://one.example.org',
            body: feed([{ title: 'A', guid: 'g-a', url: 'https://one.example/a.torrent' }]),
          },
        ],
        captured,
      ),
    });
    const response = await service.search({ query: 'q', mediaType: 'tv' });
    expect(response.errors).toEqual([{ indexerId: ghost.id, code: 'unsupported_protocol' }]);
    // The ghost row made no request; the registered row still searched.
    // (A ghost-row fetch would hit no routed target and surface as
    // 'unreachable', not the static code — the capture list proves it.)
    expect(captured).toHaveLength(1);
    expect(captured[0]).toContain('one.example.org');
    expect(response.results.map((release) => release.title)).toEqual(['A']);
  });

  it('probes an unregistered protocol as unhealthy with a static code', async () => {
    const ghost = seedRow({
      name: 'ghost',
      protocol: 'future-protocol' as IndexerProtocol,
      baseUrl: 'https://ghost.example.org',
    });
    const store = createFakeStore([ghost]);
    let fetched = 0;
    const service = createIndexerService({
      store,
      credentialKey: TEST_KEY,
      fetchImpl: async () => {
        fetched += 1;
        throw new Error('the probe must not fetch an unregistered protocol');
      },
    });
    const result = await service.test(ghost.id);
    expect(result).toEqual({ ok: false, message: 'unsupported_protocol' });
    expect(fetched).toBe(0);
    const row = await store.getById(ghost.id);
    if (!row?.health) {
      throw new Error('expected the health outcome to persist');
    }
    expect(row.health).toMatchObject({ ok: false, message: 'unsupported_protocol' });
  });
});
