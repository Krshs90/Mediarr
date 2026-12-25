import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { IndexerProtocol } from '@mediarr/shared';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import type { HttpFetch } from '../media-servers/clients.js';
import { createIndexerService, IndexerError, normalizeIndexerUrl } from './service.js';
import type { IndexerSolverSettingsStore } from './solver.js';
import type { IndexerRow, IndexerStore } from './store.js';

const TEST_KEY = '1111111111111111111111111111111111111111111111111111111111111111';
const SECRET = '***';

const BASE_REQUEST = {
  name: 'NZBGeek',
  protocol: 'newznab' as const,
  baseUrl: 'https://indexer.example.org/api',
  apiKey: SECRET,
  categories: [5070],
  enabled: true,
};

function createFakeStore(initial: IndexerRow[] = []): IndexerStore {
  const rows = [...initial];
  return {
    async list() {
      return [...rows];
    },
    async getById(id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async getByName(name) {
      return rows.find((row) => row.name === name) ?? null;
    },
    async insert(row) {
      const created: IndexerRow = {
        id: randomUUID(),
        name: row.name,
        protocol: row.protocol,
        definition: row.definition,
        baseUrl: row.baseUrl,
        apiKey: row.apiKey,
        categories: row.categories,
        enabled: row.enabled,
        createdAt: new Date('2026-12-12T00:00:00Z'),
        health: null,
      };
      rows.push(created);
      return { ...created };
    },
    async update(id, patch) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return null;
      if (patch.name !== undefined) row.name = patch.name;
      if (patch.protocol !== undefined) row.protocol = patch.protocol;
      if (patch.definition !== undefined) row.definition = patch.definition;
      if (patch.baseUrl !== undefined) row.baseUrl = patch.baseUrl;
      if (patch.apiKey !== undefined) row.apiKey = patch.apiKey;
      if (patch.categories !== undefined) row.categories = patch.categories;
      if (patch.enabled !== undefined) row.enabled = patch.enabled;
      return { ...row };
    },
    async remove(id) {
      const index = rows.findIndex((row) => row.id === id);
      if (index === -1) return false;
      rows.splice(index, 1);
      return true;
    },
    async setHealth(id, health, probed) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return;
      const unchanged =
        probed === undefined ||
        (row.protocol === probed.protocol &&
          row.definition === probed.definition &&
          row.baseUrl === probed.baseUrl &&
          row.apiKey === probed.apiKey);
      if (unchanged) row.health = health;
    },
  };
}

function createService(store: IndexerStore) {
  return createIndexerService({ store, credentialKey: TEST_KEY });
}

/** Asserts the service rejects with an IndexerError carrying status and code. */
async function expectIndexerError(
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
  throw new Error(`Expected the service to reject with ${code}`);
}

/** Asserts the URL normalizer rejects `raw` with 400 invalid_request. */
function expectRejectedUrl(raw: string, protocol?: IndexerProtocol): void {
  try {
    normalizeIndexerUrl(raw, protocol);
  } catch (error) {
    expect(error).toBeInstanceOf(IndexerError);
    const indexerError = error as IndexerError;
    expect(indexerError.status).toBe(400);
    expect(indexerError.code).toBe('invalid_request');
    return;
  }
  throw new Error(`Expected the URL normalizer to reject ${raw}`);
}

describe('indexer service (issue #76)', () => {
  it('creates an indexer with the API key encrypted at rest', async () => {
    const store = createFakeStore();
    const dto = await createService(store).create(BASE_REQUEST);

    expect(dto).toEqual({
      id: dto.id,
      name: 'NZBGeek',
      protocol: 'newznab',
      definition: null,
      baseUrl: 'https://indexer.example.org/api',
      categories: [5070],
      enabled: true,
      createdAt: '2026-12-12T00:00:00.000Z',
      health: null,
    });
    expect(dto).not.toHaveProperty('apiKey');

    const [row] = await store.list();
    if (!row) throw new Error('expected the created row');
    if (row.apiKey === null) throw new Error('expected a stored key');
    expect(row.apiKey).not.toContain(SECRET);
    expect(row.apiKey.split('.')).toHaveLength(3);
    expect(decryptSecret(TEST_KEY, row.apiKey)).toBe(SECRET);
  });

  it('refuses key operations without a credential key', async () => {
    const store = createFakeStore();
    // Built without a credentialKey on purpose — a defaulted helper would
    // silently substitute one.
    const noKey = createIndexerService({ store });
    await expectIndexerError(noKey.create(BASE_REQUEST), 503, 'credential_key_required');

    const dto = await createService(store).create(BASE_REQUEST);
    await expectIndexerError(noKey.update(dto.id, BASE_REQUEST), 503, 'credential_key_required');
  });

  it('creates a public indexer without an API key or a credential key', async () => {
    const store = createFakeStore();
    // Built without a credentialKey on purpose: a public indexer (#238)
    // stores no key, so encryption is never needed.
    const noKey = createIndexerService({ store });
    const dto = await noKey.create({ ...BASE_REQUEST, apiKey: undefined });
    expect(dto.name).toBe('NZBGeek');

    const [row] = await store.list();
    if (!row) throw new Error('expected the created row');
    expect(row.apiKey).toBeNull();
  });

  it('creates an rss indexer keyless with a query-bearing feed URL', async () => {
    const store = createFakeStore();
    // Built without a credentialKey on purpose: a public feed (#243)
    // stores no key, and its URL keeps the query parameters.
    const noKey = createIndexerService({ store });
    const dto = await noKey.create({
      name: 'Public Feed',
      protocol: 'rss',
      baseUrl: 'https://rss.example.org/feed?cat=5040',
      categories: [],
      enabled: true,
    });
    expect(dto.protocol).toBe('rss');
    expect(dto.baseUrl).toBe('https://rss.example.org/feed?cat=5040');

    const [row] = await store.list();
    if (!row) throw new Error('expected the created row');
    expect(row.apiKey).toBeNull();
  });

  it('keeps a public indexer keyless across an update without a credential key', async () => {
    const store = createFakeStore();
    const noKey = createIndexerService({ store });
    const dto = await noKey.create({ ...BASE_REQUEST, apiKey: undefined });
    const updated = await noKey.update(dto.id, {
      ...BASE_REQUEST,
      name: 'Renamed',
      apiKey: undefined,
    });
    expect(updated.name).toBe('Renamed');

    const [row] = await store.list();
    if (!row) throw new Error('expected the stored row');
    expect(row.apiKey).toBeNull();
  });

  it('rejects duplicate names with 409 name_conflict', async () => {
    const store = createFakeStore();
    const service = createService(store);
    const first = await service.create(BASE_REQUEST);
    await expectIndexerError(
      service.create({ ...BASE_REQUEST, protocol: 'torznab' }),
      409,
      'name_conflict',
    );

    const second = await service.create({ ...BASE_REQUEST, name: 'Second', protocol: 'torznab' });
    // Renaming onto an existing name conflicts; keeping one's own does not.
    await expectIndexerError(
      service.update(second.id, { ...BASE_REQUEST, name: 'NZBGeek' }),
      409,
      'name_conflict',
    );
    const renamed = await service.update(first.id, { ...BASE_REQUEST, enabled: false });
    expect(renamed.name).toBe('NZBGeek');
    expect(renamed.enabled).toBe(false);
  });

  it('keeps the stored API key when an update omits it', async () => {
    const store = createFakeStore();
    const service = createService(store);
    const dto = await service.create(BASE_REQUEST);
    const updated = await service.update(dto.id, {
      ...BASE_REQUEST,
      name: 'Renamed',
      apiKey: undefined,
    });
    expect(updated.name).toBe('Renamed');

    const [row] = await store.list();
    if (!row) throw new Error('expected the stored row');
    if (row.apiKey === null) throw new Error('expected a stored key');
    expect(decryptSecret(TEST_KEY, row.apiKey)).toBe(SECRET);
  });

  it('re-encrypts a supplied API key on update', async () => {
    const store = createFakeStore();
    const service = createService(store);
    const dto = await service.create(BASE_REQUEST);
    await service.update(dto.id, { ...BASE_REQUEST, apiKey: 'rotated-key' });

    const [row] = await store.list();
    if (!row) throw new Error('expected the stored row');
    if (row.apiKey === null) throw new Error('expected a stored key');
    expect(decryptSecret(TEST_KEY, row.apiKey)).toBe('rotated-key');
  });

  it('404s on update and remove of unknown ids', async () => {
    const store = createFakeStore();
    const service = createService(store);
    await expectIndexerError(service.update('missing-id', BASE_REQUEST), 404, 'not_found');
    await expectIndexerError(service.remove('missing-id'), 404, 'not_found');
  });

  it('lists rows as DTOs, degrading malformed jsonb to an empty category list', async () => {
    const store = createFakeStore([
      {
        id: 'ix-1',
        name: 'Corrupt',
        protocol: 'torznab',
        definition: null,
        baseUrl: 'https://corrupt.example.org',
        apiKey: 'seeded-ciphertext',
        categories: 'not-an-array',
        enabled: false,
        createdAt: new Date('2026-12-12T00:00:00Z'),
        health: null,
      },
    ]);
    const dtos = await createService(store).list();
    expect(dtos).toEqual([
      {
        id: 'ix-1',
        name: 'Corrupt',
        protocol: 'torznab',
        definition: null,
        baseUrl: 'https://corrupt.example.org',
        categories: [],
        enabled: false,
        createdAt: '2026-12-12T00:00:00.000Z',
        health: null,
      },
    ]);
  });

  it('degrades malformed stored health to null instead of crashing', async () => {
    const store = createFakeStore([
      {
        id: 'ix-1',
        name: 'CorruptHealth',
        protocol: 'torznab',
        definition: null,
        baseUrl: 'https://corrupt.example.org',
        apiKey: 'seeded-ciphertext',
        categories: [],
        enabled: true,
        createdAt: new Date('2026-12-12T00:00:00Z'),
        health: { ok: 'not-a-boolean' },
      },
    ]);
    const [dto] = await createService(store).list();
    if (!dto) throw new Error('expected one DTO');
    expect(dto.health).toBeNull();
  });
});

describe('indexer health test (issue #79)', () => {
  /** A minimal valid RSS feed — the health probe accepts an empty one. */
  const EMPTY_FEED =
    '<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>fixture</title></channel></rss>';

  /** The configured solver base URL in the solver tests below (#245). */
  const SOLVER_URL = 'http://solver.example.org:8191';

  function solverStore(url: string | null): IndexerSolverSettingsStore {
    return {
      async getUrl() {
        return url;
      },
      async setUrl() {
        // Unused in probe tests.
      },
    };
  }

  function seedWithKey(overrides: Partial<IndexerRow> = {}): IndexerRow {
    return {
      id: randomUUID(),
      name: 'probe-target',
      protocol: 'torznab',
      definition: null,
      baseUrl: 'https://probe.example.org/api',
      apiKey: encryptSecret(TEST_KEY, SECRET),
      categories: [],
      enabled: true,
      createdAt: new Date('2026-12-12T00:00:00Z'),
      health: null,
      ...overrides,
    };
  }

  function fetchReturning(status: number, body: string): HttpFetch {
    return async () => ({
      status,
      headers: { get: () => null },
      json: async () => ({}),
      text: async () => body,
    });
  }

  it('marks a valid (even empty) feed healthy and persists the outcome', async () => {
    const seeded = seedWithKey();
    const store = createFakeStore([seeded]);
    const service = createIndexerService({
      store,
      credentialKey: TEST_KEY,
      fetchImpl: fetchReturning(200, EMPTY_FEED),
    });
    const result = await service.test(seeded.id);

    expect(result).toEqual({ ok: true, name: 'probe-target' });
    const row = await store.getById(seeded.id);
    if (!row?.health) throw new Error('expected the health outcome to persist');
    expect(row.health).toMatchObject({
      ok: true,
      name: 'probe-target',
      checkedAt: expect.any(String),
    });
  });

  it('drops the outcome of a probe that an edit overtook', async () => {
    const seeded = seedWithKey();
    // Snapshot reads, like Postgres: the probe must not see the edit through
    // a shared object.
    const base = createFakeStore([seeded]);
    const store: IndexerStore = {
      ...base,
      getById: async (id) => {
        const row = await base.getById(id);
        return row && { ...row };
      },
    };
    const service = createIndexerService({
      store,
      credentialKey: TEST_KEY,
      fetchImpl: async () => {
        await service.update(seeded.id, {
          ...BASE_REQUEST,
          baseUrl: 'https://corrected.example.org/api',
        });
        throw new Error('the old URL is dead');
      },
    });
    const result = await service.test(seeded.id);

    expect(result.ok).toBe(false);
    const row = await store.getById(seeded.id);
    expect(row?.baseUrl).toBe('https://corrected.example.org/api');
    expect(row?.health).toBeNull();
  });

  it('requests a check after saving an enabled indexer only', async () => {
    const store = createFakeStore();
    const requested: string[] = [];
    const service = createIndexerService({
      store,
      credentialKey: TEST_KEY,
      requestCheck: async (id) => {
        // By now the old outcome must be gone, or it could wipe the new one.
        expect((await store.getById(id))?.health).toBeNull();
        requested.push(id);
      },
    });
    const created = await service.create(BASE_REQUEST);
    expect(requested).toEqual([created.id]);

    await store.setHealth(created.id, { ok: true, checkedAt: '2026-12-12T00:00:00.000Z' });
    await service.update(created.id, BASE_REQUEST);
    expect(requested).toEqual([created.id, created.id]);

    await service.update(created.id, { ...BASE_REQUEST, enabled: false });
    await service.create({ ...BASE_REQUEST, name: 'Disabled', enabled: false });
    expect(requested).toHaveLength(2);
  });

  it('maps a 401 to invalid_api_key and persists it', async () => {
    const seeded = seedWithKey();
    const store = createFakeStore([seeded]);
    const service = createIndexerService({
      store,
      credentialKey: TEST_KEY,
      fetchImpl: fetchReturning(401, ''),
    });
    const result = await service.test(seeded.id);
    expect(result).toEqual({ ok: false, message: 'invalid_api_key' });

    const row = await store.getById(seeded.id);
    if (!row?.health) throw new Error('expected the health outcome to persist');
    expect(row.health).toMatchObject({ ok: false, message: 'invalid_api_key' });
  });

  it('maps a keyless indexer 401 to access_denied and persists it', async () => {
    // #240: with no stored key there is nothing to be "invalid" — the
    // rejection is about anonymous access. A keyless probe also needs no
    // credential key (#238), so it is omitted on purpose.
    const seeded = seedWithKey({ apiKey: null });
    const store = createFakeStore([seeded]);
    const service = createIndexerService({
      store,
      fetchImpl: fetchReturning(401, ''),
    });
    const result = await service.test(seeded.id);
    expect(result).toEqual({ ok: false, message: 'access_denied' });

    const row = await store.getById(seeded.id);
    if (!row?.health) throw new Error('expected the health outcome to persist');
    expect(row.health).toMatchObject({ ok: false, message: 'access_denied' });
  });

  // The solver composition (#245): a configured FlareSolverr solver takes
  // over challenge-shaped probe rejections. Its failures say solver_*,
  // never the indexer's own codes (#240's lesson).
  it('routes a challenge-shaped probe rejection through the solver', async () => {
    const captured: string[] = [];
    const seeded = seedWithKey({ apiKey: null });
    const store = createFakeStore([seeded]);
    const solvedFeed = JSON.stringify({
      status: 'ok',
      message: '',
      solution: { status: 200, response: EMPTY_FEED },
    });
    const service = createIndexerService({
      store,
      fetchImpl: async (url) => {
        captured.push(url);
        if (url.startsWith(SOLVER_URL)) {
          return {
            status: 200,
            headers: { get: () => null },
            json: async () => JSON.parse(solvedFeed),
            text: async () => '',
          };
        }
        return {
          status: 403,
          headers: { get: (name) => (name === 'cf-mitigated' ? 'challenge' : null) },
          json: async () => ({}),
          text: async () => '',
        };
      },
      solverSettings: solverStore(SOLVER_URL),
    });
    const result = await service.test(seeded.id);
    expect(result).toEqual({ ok: true, name: 'probe-target' });
    // The probe went direct first, then through the solver on the wall.
    expect(captured).toHaveLength(2);
    expect(captured[0]?.startsWith(seeded.baseUrl)).toBe(true);
    expect(captured[1]).toBe(`${SOLVER_URL}/v1`);
  });

  it('reports solver_unreachable when the solver is down behind a challenge', async () => {
    const seeded = seedWithKey({ apiKey: null });
    const store = createFakeStore([seeded]);
    const service = createIndexerService({
      store,
      fetchImpl: async (url) => {
        if (url.startsWith(SOLVER_URL)) {
          throw new Error('connect ECONNREFUSED');
        }
        return {
          status: 403,
          headers: { get: (name) => (name === 'cf-mitigated' ? 'challenge' : null) },
          json: async () => ({}),
          text: async () => '',
        };
      },
      solverSettings: solverStore(SOLVER_URL),
    });
    // #240's lesson: the indexer is fine — the solver is the problem.
    expect(await service.test(seeded.id)).toEqual({
      ok: false,
      message: 'solver_unreachable',
    });
  });

  it('reports solver_error when the solver cannot load the page', async () => {
    const seeded = seedWithKey({ apiKey: null });
    const store = createFakeStore([seeded]);
    const service = createIndexerService({
      store,
      fetchImpl: async (url) => {
        if (url.startsWith(SOLVER_URL)) {
          return {
            status: 200,
            headers: { get: () => null },
            json: async () => ({ status: 'error', message: 'unable to load page' }),
            text: async () => '',
          };
        }
        return {
          status: 403,
          headers: { get: (name) => (name === 'cf-mitigated' ? 'challenge' : null) },
          json: async () => ({}),
          text: async () => '',
        };
      },
      solverSettings: solverStore(SOLVER_URL),
    });
    expect(await service.test(seeded.id)).toEqual({ ok: false, message: 'solver_error' });
  });

  it('keeps the access_denied code when no solver is configured', async () => {
    // The same challenge-shaped 403 without a solver setting stays the
    // wire code's business (#240) — the feature is strictly additive.
    const seeded = seedWithKey({ apiKey: null });
    const store = createFakeStore([seeded]);
    const service = createIndexerService({
      store,
      fetchImpl: async () => ({
        status: 403,
        headers: { get: (name) => (name === 'cf-mitigated' ? 'challenge' : null) },
        json: async () => ({}),
        text: async () => '',
      }),
    });
    expect(await service.test(seeded.id)).toEqual({ ok: false, message: 'access_denied' });
  });

  it('maps an HTML error page served with 200 to malformed_feed', async () => {
    const seeded = seedWithKey();
    const store = createFakeStore([seeded]);
    const service = createIndexerService({
      store,
      credentialKey: TEST_KEY,
      fetchImpl: fetchReturning(200, '<html><body>Cloudflare</body></html>'),
    });
    expect(await service.test(seeded.id)).toEqual({ ok: false, message: 'malformed_feed' });
  });

  it('routes by protocol and sends the probe query with the stored key', async () => {
    const captured: string[] = [];
    const seeded = seedWithKey({
      protocol: 'newznab',
      name: 'usenet-one',
    });
    const store = createFakeStore([seeded]);
    const service = createIndexerService({
      store,
      credentialKey: TEST_KEY,
      fetchImpl: async (url) => {
        captured.push(url);
        return {
          status: 200,
          headers: { get: () => null },
          json: async () => ({}),
          text: async () => EMPTY_FEED,
        };
      },
    });
    await service.test(seeded.id);

    const [url] = captured;
    if (!url) throw new Error('expected the probe to fetch');
    const parsed = new URL(url);
    expect(parsed.pathname).toBe('/api');
    expect(parsed.searchParams.get('t')).toBe('search');
    expect(parsed.searchParams.get('q')).toBe('mediarr');
    expect(parsed.searchParams.get('limit')).toBe('1');
    expect(parsed.searchParams.get('apikey')).toBe(SECRET);
  });

  it('probes a public indexer anonymously, without a credential key', async () => {
    const captured: string[] = [];
    const seeded = seedWithKey({ apiKey: null });
    const store = createFakeStore([seeded]);
    const service = createIndexerService({
      store,
      // No credentialKey on purpose: a keyless probe needs none (#238).
      fetchImpl: async (url) => {
        captured.push(url);
        return {
          status: 200,
          headers: { get: () => null },
          json: async () => ({}),
          text: async () => EMPTY_FEED,
        };
      },
    });
    expect(await service.test(seeded.id)).toEqual({ ok: true, name: 'probe-target' });

    const [url] = captured;
    if (!url) throw new Error('expected the probe to fetch');
    expect(new URL(url).searchParams.has('apikey')).toBe(false);
  });

  it('probes an rss indexer by fetching the feed URL verbatim', async () => {
    const captured: string[] = [];
    const seeded = seedWithKey({
      name: 'public-feed',
      protocol: 'rss',
      baseUrl: 'https://rss.example.org/feed?cat=5040',
      apiKey: null,
    });
    const store = createFakeStore([seeded]);
    const service = createIndexerService({
      store,
      // No credentialKey on purpose: a keyless feed probe needs none (#238).
      fetchImpl: async (url) => {
        captured.push(url);
        return {
          status: 200,
          headers: { get: () => null },
          json: async () => ({}),
          text: async () => EMPTY_FEED,
        };
      },
    });
    expect(await service.test(seeded.id)).toEqual({ ok: true, name: 'public-feed' });
    const [url] = captured;
    if (!url) throw new Error('expected the probe to fetch');
    // Verbatim: no /api path, no t/q/cat/limit wire parameters — the cat
    // above is the feed's own query parameter.
    expect(url).toBe('https://rss.example.org/feed?cat=5040');
  });

  it('probes a scraper row through its built-in definition', async () => {
    const captured: string[] = [];
    const seeded = seedWithKey({
      name: 'scraper-one',
      protocol: 'scraper',
      definition: 'proof-table',
      baseUrl: 'https://scraper.example.org',
      apiKey: null,
    });
    const service = createIndexerService({
      store: createFakeStore([seeded]),
      // No credentialKey on purpose: a keyless scraper probe needs none
      // (#238). The page fixture is an inline table row — enough structure
      // for the probe's parse step.
      fetchImpl: async (url) => {
        captured.push(url);
        return {
          status: 200,
          headers: { get: () => null },
          json: async () => ({}),
          text: async () =>
            '<html><body><table><tr class="result-row"><td class="cell-title">' +
            '<a href="/download/1.torrent">Release</a></td></tr></table></body></html>',
        };
      },
    });
    expect(await service.test(seeded.id)).toEqual({ ok: true, name: 'scraper-one' });
    const [url] = captured;
    if (!url) throw new Error('expected the probe to fetch');
    // The probe URL is the definition's template against the stored base,
    // carrying the health-probe query (#79).
    expect(url).toBe('https://scraper.example.org/search/mediarr/all/');
  });

  it('reports a scraper row with an unresolvable definition as unknown_definition without a request', async () => {
    const seeded = seedWithKey({
      name: 'scraper-gone',
      protocol: 'scraper',
      definition: 'no-such-site',
      baseUrl: 'https://scraper.example.org',
      apiKey: null,
    });
    const service = createIndexerService({
      store: createFakeStore([seeded]),
      fetchImpl: async () => {
        throw new Error('the probe must not fetch an unresolvable definition');
      },
    });
    expect(await service.test(seeded.id)).toEqual({ ok: false, message: 'unknown_definition' });
  });

  it('404s unknown ids and 503s a keyed probe without a credential key', async () => {
    const seeded = seedWithKey();
    const store = createFakeStore([seeded]);
    const service = createIndexerService({
      store,
      credentialKey: TEST_KEY,
      fetchImpl: fetchReturning(200, EMPTY_FEED),
    });
    await expectIndexerError(service.test('missing-id'), 404, 'not_found');

    // The row lookup precedes the credential check: an unknown id is a 404
    // even without a key, while a stored key still needs CREDENTIAL_KEY.
    const noKey = createIndexerService({ store });
    await expectIndexerError(noKey.test('missing-id'), 404, 'not_found');
    await expectIndexerError(noKey.test(seeded.id), 503, 'credential_key_required');
  });

  it('clears the stored health when an update changes the configuration', async () => {
    const seeded = seedWithKey();
    seeded.health = { ok: true, name: 'probe-target', checkedAt: '2026-12-12T00:00:00.000Z' };
    const store = createFakeStore([seeded]);
    const service = createIndexerService({
      store,
      credentialKey: TEST_KEY,
      fetchImpl: fetchReturning(200, EMPTY_FEED),
    });
    await service.update(seeded.id, { ...BASE_REQUEST, baseUrl: seeded.baseUrl });

    const row = await store.getById(seeded.id);
    expect(row?.health).toBeNull();
  });
});

describe('normalizeIndexerUrl (issue #76)', () => {
  it('keeps paths and strips trailing slashes', () => {
    expect(normalizeIndexerUrl('https://indexer.example.org/api/')).toBe(
      'https://indexer.example.org/api',
    );
    expect(normalizeIndexerUrl('http://indexer.example.org')).toBe('http://indexer.example.org');
    expect(normalizeIndexerUrl('  https://indexer.example.org/api  ')).toBe(
      'https://indexer.example.org/api',
    );
  });

  it('rejects non-http schemes, userinfo, queries, fragments and garbage', () => {
    expectRejectedUrl('ftp://indexer.example.org');
    expectRejectedUrl('https://user:***@indexer.example.org');
    expectRejectedUrl('https://indexer.example.org/?apikey=***');
    expectRejectedUrl('https://indexer.example.org/api#frag');
    expectRejectedUrl('not a url');
  });

  it('keeps query parameters for rss feed URLs only (#243)', () => {
    expect(normalizeIndexerUrl('https://rss.example.org/feed?cat=5040', 'rss')).toBe(
      'https://rss.example.org/feed?cat=5040',
    );
    // The trailing-slash normalization never touches a query value.
    expect(normalizeIndexerUrl('https://rss.example.org/feed?cat=a/', 'rss')).toBe(
      'https://rss.example.org/feed?cat=a/',
    );
    // Torznab/Newznab keep refusing queries — their clients append the api
    // path — while rss still refuses userinfo, fragments and bad schemes.
    expectRejectedUrl('https://indexer.example.org/api?x=1', 'torznab');
    expectRejectedUrl('https://indexer.example.org/api?x=1', 'newznab');
    expectRejectedUrl('https://user:***@rss.example.org/feed?cat=1', 'rss');
    expectRejectedUrl('https://rss.example.org/feed?cat=1#frag', 'rss');
    expectRejectedUrl('ftp://rss.example.org/feed', 'rss');
  });
});

describe('scraper definition validation (M17 slice D, #244)', () => {
  const SCRAPER_REQUEST = {
    name: 'Scraper One',
    protocol: 'scraper' as const,
    definition: 'proof-table',
    baseUrl: 'https://scraper.example.org',
    categories: [],
    enabled: true,
  };

  it('creates a scraper indexer naming a built-in definition', async () => {
    const store = createFakeStore();
    const dto = await createService(store).create(SCRAPER_REQUEST);
    expect(dto.protocol).toBe('scraper');
    expect(dto.definition).toBe('proof-table');
    const [row] = await store.list();
    if (!row) throw new Error('expected the created row');
    expect(row.definition).toBe('proof-table');
  });

  it('refuses a missing, unknown or misplaced definition with 400', async () => {
    const service = createService(createFakeStore());
    // No definition at all: a scraper row must name a built-in one.
    await expectIndexerError(
      service.create({ ...SCRAPER_REQUEST, definition: undefined }),
      400,
      'invalid_request',
    );
    await expectIndexerError(
      service.create({ ...SCRAPER_REQUEST, definition: 'no-such-site' }),
      400,
      'invalid_request',
    );
    // A definition is meaningless on a wire protocol.
    await expectIndexerError(
      service.create({ ...BASE_REQUEST, definition: 'proof-table' }),
      400,
      'invalid_request',
    );
  });

  it('drops the definition when an update switches the protocol', async () => {
    const service = createService(createFakeStore());
    const created = await service.create(SCRAPER_REQUEST);
    // PUT is a full replace: the wire-protocol request carries no
    // definition, so the stored one is cleared.
    const updated = await service.update(created.id, BASE_REQUEST);
    expect(updated.protocol).toBe('newznab');
    expect(updated.definition).toBeNull();
  });
});