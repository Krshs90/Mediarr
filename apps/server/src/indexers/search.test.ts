import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { encryptSecret } from '../lib/crypto.js';
import type { HttpFetch } from '../media-servers/clients.js';
import {
  createIndexerSearchService,
  effectiveCategories,
  type IndexerSearchService,
} from './search.js';
import { IndexerError } from './service.js';
import type { IndexerSolverSettingsStore } from './solver.js';
import type { IndexerRow, IndexerStore } from './store.js';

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
      throw new Error('unused in search tests');
    },
    async update() {
      throw new Error('unused in search tests');
    },
    async remove() {
      throw new Error('unused in search tests');
    },
    async setHealth() {
      // Health writes belong to the CRUD service (#79), not the search fan-out.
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
  /** A JSON body for routes whose consumer parses JSON (the solver, #245). */
  jsonBody?: unknown;
  status?: number;
  headers?: Record<string, string>;
  error?: Error;
}

/** Routes fetches by base URL so several indexers can answer one search. */
function routedFetch(indexers: FakeIndexer[], captured?: string[]): HttpFetch {
  return async (url) => {
    captured?.push(url);
    const target = indexers.find((indexer) => url.startsWith(indexer.baseUrl));
    if (!target) {
      throw new Error('unexpected fetch target');
    }
    if (target.error !== undefined) {
      throw target.error;
    }
    const status = target.status ?? 200;
    const body = target.body ?? '';
    const headers = target.headers ?? {};
    return {
      status,
      headers: {
        get: (name) => {
          const lowered = name.toLowerCase();
          for (const [key, value] of Object.entries(headers)) {
            if (key === lowered) {
              return value;
            }
          }
          return null;
        },
      },
      json: async () => target.jsonBody ?? {},
      text: async () => body,
    };
  };
}

/** Asserts the service rejects with an IndexerError carrying status and code. */
async function expectSearchError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(IndexerError);
    const indexerError = error as IndexerError;
    expect(indexerError.status).toBe(status);
    expect(indexerError.code).toBe(code);
    return;
  }
  throw new Error(`Expected the search to reject with ${code}`);
}

function createService(
  rows: IndexerRow[],
  fetchImpl: HttpFetch,
  solverSettings?: IndexerSolverSettingsStore,
): IndexerSearchService {
  return createIndexerSearchService({
    store: createFakeStore(rows),
    credentialKey: TEST_KEY,
    fetchImpl,
    solverSettings,
  });
}

describe('solver composition in the fan-out (#245)', () => {
  const SOLVER_URL = 'http://solver.example.org:8191';
  const RELEASE_ITEM = {
    title: 'Abbott Elementary S01E01 1080p WEB-DD',
    guid: 'hash-a1',
    url: 'https://fixture.example/dl/a.torrent',
  };

  function solverSettingsStub(url: string | null): IndexerSolverSettingsStore {
    return {
      async getUrl() {
        return url;
      },
      async setUrl() {
        // Unused in fan-out tests.
      },
    };
  }

  /** The direct route answers with the Cloudflare challenge shape. */
  function challenged(baseUrl: string): FakeIndexer {
    return {
      baseUrl,
      status: 403,
      headers: { 'cf-mitigated': 'challenge' },
      body: '',
    };
  }

  it('keeps a direct success direct — the solver is never called', async () => {
    const captured: string[] = [];
    const row = seedRow();
    const service = createService(
      [row],
      routedFetch(
        [
          { baseUrl: row.baseUrl, body: feed([RELEASE_ITEM]) },
          { baseUrl: SOLVER_URL, body: '' },
        ],
        captured,
      ),
      solverSettingsStub(SOLVER_URL),
    );
    const response = await service.search({ query: 'Abbott', mediaType: 'tv' });
    expect(response.errors).toEqual([]);
    expect(response.results).toHaveLength(1);
    // Only the direct target was fetched.
    expect(captured).toHaveLength(1);
    expect(captured[0]?.startsWith(row.baseUrl)).toBe(true);
  });

  it('reports solver_unreachable when the solver is down behind a challenge', async () => {
    const row = seedRow({ apiKey: null });
    const service = createService(
      [row],
      routedFetch([
        challenged(row.baseUrl),
        { baseUrl: SOLVER_URL, error: new Error('connect ECONNREFUSED') },
      ]),
      solverSettingsStub(SOLVER_URL),
    );
    const response = await service.search({ query: 'Abbott', mediaType: 'tv' });
    expect(response.results).toEqual([]);
    // #240's lesson: the indexer is fine — the solver is the problem.
    expect(response.errors).toEqual([{ indexerId: row.id, code: 'solver_unreachable' }]);
  });

  it('returns the releases the solver loaded', async () => {
    const row = seedRow({ apiKey: null });
    const service = createService(
      [row],
      routedFetch([
        challenged(row.baseUrl),
        {
          baseUrl: SOLVER_URL,
          jsonBody: {
            status: 'ok',
            message: '',
            solution: { status: 200, response: feed([RELEASE_ITEM]) },
          },
        },
      ]),
      solverSettingsStub(SOLVER_URL),
    );
    const response = await service.search({ query: 'Abbott', mediaType: 'tv' });
    expect(response.errors).toEqual([]);
    expect(response.results).toEqual([expect.objectContaining({ title: RELEASE_ITEM.title })]);
  });

  it('keeps the wire codes when no solver is configured', async () => {
    // The same challenge-shaped 403 without a solver setting stays the
    // wire code's business (#240) — the feature is strictly additive.
    const row = seedRow({ apiKey: null });
    const service = createService([row], routedFetch([challenged(row.baseUrl)]));
    const response = await service.search({ query: 'Abbott', mediaType: 'tv' });
    expect(response.errors).toEqual([{ indexerId: row.id, code: 'access_denied' }]);
  });
});

describe('indexer search service (issue #78)', () => {
  it('fans out across enabled indexers and dedupes shared releases', async () => {
    const captured: string[] = [];
    const one = seedRow();
    const two = seedRow({
      name: 'second',
      protocol: 'newznab',
      baseUrl: 'https://two.example.org',
      apiKey: encryptSecret(TEST_KEY, 'key-two'),
    });
    const service = createService(
      [one, two],
      routedFetch(
        [
          {
            baseUrl: 'https://one.example.org',
            body: feed([
              { title: 'Shared Release', guid: 'hash-shared', url: 'https://one.example/dl/a.torrent' },
            ]),
          },
          {
            baseUrl: 'https://two.example.org',
            body: feed([
              // Same release from the second indexer: guid differs only in case.
              { title: 'Shared Release (nzb)', guid: 'HASH-SHARED', url: 'https://two.example/dl/a.nzb' },
              { title: 'Only On Two', guid: 'hash-b', url: 'https://two.example/dl/b.nzb' },
            ]),
          },
        ],
        captured,
      ),
    );
    const response = await service.search({ query: 'shared', mediaType: 'tv' });

    expect(response.results.map((release) => release.title)).toEqual([
      'Shared Release',
      'Only On Two',
    ]);
    expect(response.errors).toEqual([]);
    // Neither indexer has configured categories: the full TV mapping goes out.
    expect(captured).toHaveLength(2);
    for (const url of captured) {
      expect(new URL(url).searchParams.get('cat')).toBe('5000,5030,5040');
    }
  });

  it('skips disabled indexers', async () => {
    const captured: string[] = [];
    const one = seedRow();
    const off = seedRow({
      name: 'off',
      baseUrl: 'https://off.example.org',
      enabled: false,
    });
    const service = createService(
      [one, off],
      routedFetch([
        {
          baseUrl: 'https://one.example.org',
          body: feed([{ title: 'A', guid: 'g-a', url: 'https://one.example/a.torrent' }]),
        },
      ], captured),
    );
    const response = await service.search({ query: 'q', mediaType: 'tv' });
    expect(response.results).toHaveLength(1);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toContain('one.example.org');
  });

  it('queries public (keyless) indexers without a credential key', async () => {
    const captured: string[] = [];
    const publicOne = seedRow({
      name: 'public',
      baseUrl: 'https://public.example.org',
      apiKey: null,
    });
    const service = createIndexerSearchService({
      // No credentialKey on purpose: a keyless fan-out needs none (#238).
      store: createFakeStore([publicOne]),
      fetchImpl: routedFetch(
        [
          {
            baseUrl: 'https://public.example.org',
            body: feed([{ title: 'P', guid: 'g-p', url: 'https://public.example/p.torrent' }]),
          },
        ],
        captured,
      ),
    });
    const response = await service.search({ query: 'q', mediaType: 'tv' });
    expect(response.results.map((release) => release.title)).toEqual(['P']);
    expect(response.errors).toEqual([]);
    const [url] = captured;
    if (!url) throw new Error('expected the service to fetch');
    expect(new URL(url).searchParams.has('apikey')).toBe(false);
  });

  it('intersects configured categories and skips non-overlapping indexers', async () => {
    const captured: string[] = [];
    const partial = seedRow({ name: 'partial', categories: [5040, 5070] });
    const none = seedRow({ name: 'none', categories: [9999] });
    const service = createService(
      [partial, none],
      routedFetch([
        {
          baseUrl: 'https://one.example.org',
          body: feed([{ title: 'A', guid: 'g-a', url: 'https://one.example/a.torrent' }]),
        },
      ], captured),
    );
    const response = await service.search({ query: 'q', mediaType: 'tv' });
    // Only the overlapping category goes out; the non-overlapping indexer
    // is skipped without a request and without an error.
    const [url] = captured;
    if (!url) throw new Error('expected exactly one fetch');
    expect(captured).toHaveLength(1);
    expect(new URL(url).searchParams.get('cat')).toBe('5040');
    expect(response.errors).toEqual([]);
    expect(response.results).toHaveLength(1);
  });

  it('isolates per-indexer failures into the errors array', async () => {
    const bad = seedRow({ name: 'bad-key', baseUrl: 'https://bad.example.org' });
    const good = seedRow({
      name: 'good',
      baseUrl: 'https://good.example.org',
      apiKey: encryptSecret(TEST_KEY, 'key-good'),
    });
    const boom = seedRow({ name: 'boom', baseUrl: 'https://boom.example.org' });
    const service = createService(
      [bad, good, boom],
      routedFetch([
        { baseUrl: 'https://bad.example.org', status: 401 },
        {
          baseUrl: 'https://good.example.org',
          body: feed([{ title: 'G', guid: 'g-g', url: 'https://good.example/g.torrent' }]),
        },
        { baseUrl: 'https://boom.example.org', error: new Error('exploded') },
      ]),
    );
    const response = await service.search({ query: 'q', mediaType: 'tv' });
    expect(response.results.map((release) => release.title)).toEqual(['G']);
    // Failures are reported in store order with static codes only. The
    // client already classifies a thrown fetch error as unreachable, so
    // that is the code that reaches the errors array.
    expect(response.errors).toEqual([
      { indexerId: bad.id, code: 'invalid_api_key' },
      { indexerId: boom.id, code: 'unreachable' },
    ]);
  });

  it('reports access_denied for a keyless indexer that rejects', async () => {
    const keyless = seedRow({
      name: 'keyless',
      baseUrl: 'https://keyless.example.org',
      apiKey: null,
    });
    const service = createService(
      [keyless],
      routedFetch([{ baseUrl: 'https://keyless.example.org', status: 401 }]),
    );
    const response = await service.search({ query: 'q', mediaType: 'tv' });
    // #240: a keyless rejection is not an invalid key — its own static code.
    expect(response.results).toEqual([]);
    expect(response.errors).toEqual([{ indexerId: keyless.id, code: 'access_denied' }]);
  });

  it('caps merged results at the requested limit', async () => {
    const one = seedRow();
    const two = seedRow({
      name: 'two',
      baseUrl: 'https://two.example.org',
      apiKey: encryptSecret(TEST_KEY, 'key-two'),
    });
    const service = createService(
      [one, two],
      routedFetch([
        {
          baseUrl: 'https://one.example.org',
          body: feed([
            { title: 'A1', guid: 'g1', url: 'https://one.example/1' },
            { title: 'A2', guid: 'g2', url: 'https://one.example/2' },
          ]),
        },
        {
          baseUrl: 'https://two.example.org',
          body: feed([
            { title: 'B1', guid: 'g3', url: 'https://two.example/3' },
            { title: 'B2', guid: 'g4', url: 'https://two.example/4' },
          ]),
        },
      ]),
    );
    const response = await service.search({ query: 'q', mediaType: 'tv', limit: 3 });
    expect(response.results.map((release) => release.title)).toEqual(['A1', 'A2', 'B1']);
  });

  it('rejects unsupported media types and missing credential keys', async () => {
    const rows = [seedRow()];
    const fetchImpl = routedFetch([]);
    await expectSearchError(
      createService(rows, fetchImpl).search({ query: 'q', mediaType: 'games' }),
      400,
      'unsupported_media_type',
    );
    // Built without a credentialKey on purpose — a defaulted helper would
    // silently substitute one.
    await expectSearchError(
      createIndexerSearchService({ store: createFakeStore(rows), fetchImpl }).search({
        query: 'q',
        mediaType: 'tv',
      }),
      503,
      'credential_key_required',
    );
  });

  it('passes the query and limit through to the indexer request', async () => {
    const captured: string[] = [];
    const service = createService(
      [seedRow()],
      routedFetch([{ baseUrl: 'https://one.example.org', body: feed([]) }], captured),
    );
    await service.search({ query: 'Abbott Elementary S01E02', mediaType: 'tv', limit: 25 });
    const [url] = captured;
    if (!url) throw new Error('expected the service to fetch');
    const params = new URL(url).searchParams;
    expect(params.get('t')).toBe('search');
    expect(params.get('q')).toBe('Abbott Elementary S01E02');
    expect(params.get('limit')).toBe('25');
  });
});

describe('effectiveCategories (issue #78)', () => {
  const MAPPED = [5000, 5030, 5040];

  it('falls back to the full mapping when no categories are configured', () => {
    expect(effectiveCategories(seedRow({ categories: [] }), MAPPED)).toEqual(MAPPED);
    // Malformed jsonb degrades to the fallback, never a crash.
    expect(effectiveCategories(seedRow({ categories: 'not-an-array' }), MAPPED)).toEqual(MAPPED);
  });

  it('intersects configured categories, preserving mapping order', () => {
    expect(effectiveCategories(seedRow({ categories: [5040, 5070] }), MAPPED)).toEqual([5040]);
    expect(effectiveCategories(seedRow({ categories: [5070] }), MAPPED)).toEqual([]);
  });
});

describe('rss fan-out (M17 slice C, #243)', () => {
  it('mixes rss feed rows with torznab rows in one search', async () => {
    const captured: string[] = [];
    const rssRow = seedRow({
      name: 'public-feed',
      protocol: 'rss',
      baseUrl: 'https://rss.example.org/feed',
      apiKey: null,
    });
    const torznabRow = seedRow();
    const service = createService(
      [rssRow, torznabRow],
      routedFetch(
        [
          {
            baseUrl: 'https://rss.example.org/feed',
            body: feed([
              { title: 'Abbott Elementary S01E02 1080p', guid: 'g-rss', url: 'https://rss.example/dl/a.torrent' },
            ]),
          },
          {
            baseUrl: 'https://one.example.org',
            body: feed([
              { title: 'Abbott Elementary S01E02 720p', guid: 'g-tor', url: 'http://127.0.0.1:9117/dl/b.torrent' },
            ]),
          },
        ],
        captured,
      ),
    );
    const response = await service.search({ query: 'Abbott', mediaType: 'tv' });
    expect(response.errors).toEqual([]);
    expect(response.results.map((release) => release.title)).toEqual([
      'Abbott Elementary S01E02 1080p',
      'Abbott Elementary S01E02 720p',
    ]);
    // The rss fetch is the feed URL verbatim — no api path, no wire
    // parameters; the torznab fetch keeps the api?t=search shape.
    const [rssUrl, torznabUrl] = captured;
    if (!rssUrl || !torznabUrl) {
      throw new Error('expected both providers to fetch');
    }
    expect(rssUrl).toBe('https://rss.example.org/feed');
    const torznabParams = new URL(torznabUrl).searchParams;
    expect(torznabParams.get('t')).toBe('search');
    expect(torznabParams.get('cat')).toBe('5000,5030,5040');
  });

  it('never skips an rss row on the category gate', async () => {
    const captured: string[] = [];
    const rssRow = seedRow({
      name: 'gated-feed',
      protocol: 'rss',
      baseUrl: 'https://rss.example.org/feed',
      apiKey: null,
      // Ids that do not overlap the TV mapping: for a category-aware
      // indexer this skips the row without a request (#78) — feeds carry
      // no category vocabulary, so the gate must not apply (#243).
      categories: [9999],
    });
    const service = createService(
      [rssRow],
      routedFetch(
        [
          {
            baseUrl: 'https://rss.example.org/feed',
            body: feed([
              { title: 'Abbott Elementary S01E02', guid: 'g-rss', url: 'https://rss.example/dl/a.torrent' },
            ]),
          },
        ],
        captured,
      ),
    );
    const response = await service.search({ query: 'Abbott', mediaType: 'tv' });
    expect(captured).toHaveLength(1);
    expect(response.errors).toEqual([]);
    expect(response.results.map((release) => release.title)).toEqual([
      'Abbott Elementary S01E02',
    ]);
  });
});

describe('scraper fan-out (M17 slice D, #244)', () => {
  function fixture(name: string): string {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- every call site passes a literal fixture name; the path is anchored to this test file
    return readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');
  }

  it('routes a scraper row through its definition and maps the page', async () => {
    const captured: string[] = [];
    const scraperRow = seedRow({
      name: 'scraper-one',
      protocol: 'scraper',
      definition: 'proof-table',
      baseUrl: 'https://scraper.example.org',
      apiKey: null,
      // Ids that do not overlap the TV mapping: scrapers carry no category
      // vocabulary, so the #78 gate must not skip the row (#243's posture).
      categories: [9999],
    });
    const service = createService(
      [scraperRow],
      routedFetch(
        [{ baseUrl: 'https://scraper.example.org', body: fixture('scraper-table.html') }],
        captured,
      ),
    );
    const response = await service.search({ query: 'Abbott', mediaType: 'tv' });
    expect(response.errors).toEqual([]);
    expect(response.results.map((release) => release.title)).toEqual([
      'Abbott Elementary S01E01 1080p WEB-DD P5 H264-iND',
      'Abbott Elementary S01E02 720p WEB-DL AAC2.0 H264-KOGi',
      'Abbott Elementary S01E03 1080p WEB-DL DD P5 H264-iND',
    ]);
    const [url] = captured;
    if (!url) throw new Error('expected the scraper to fetch');
    // The definition's template against the stored base — the query is
    // URL-encoded, and the proof-table definition maps no {category}.
    expect(url).toBe('https://scraper.example.org/search/Abbott/all/');
  });

  it('isolates an unresolvable definition into the errors array without a request', async () => {
    const captured: string[] = [];
    const ghost = seedRow({
      name: 'scraper-gone',
      protocol: 'scraper',
      definition: 'no-such-site',
      baseUrl: 'https://ghost.example.org',
      apiKey: null,
    });
    const good = seedRow({
      name: 'good',
      baseUrl: 'https://good.example.org',
      apiKey: encryptSecret(TEST_KEY, 'key-good'),
    });
    const service = createService(
      [ghost, good],
      routedFetch(
        [
          {
            baseUrl: 'https://good.example.org',
            body: feed([{ title: 'G', guid: 'g-g', url: 'https://good.example/g.torrent' }]),
          },
        ],
        captured,
      ),
    );
    const response = await service.search({ query: 'q', mediaType: 'tv' });
    expect(response.results.map((release) => release.title)).toEqual(['G']);
    expect(response.errors).toEqual([{ indexerId: ghost.id, code: 'unknown_definition' }]);
    // The failure resolves before any request — only the good row fetched.
    expect(captured).toHaveLength(1);
  });
});