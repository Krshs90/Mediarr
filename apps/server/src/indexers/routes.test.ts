import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../lib/crypto.js';
import type { HttpFetch } from '../media-servers/clients.js';
import { createIndexerService, IndexerError } from './service.js';
import { indexerRoutes } from './routes.js';
import type { IndexerSearchService } from './search.js';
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
    async setHealth(id, health) {
      const row = rows.find((candidate) => candidate.id === id);
      if (row) row.health = health;
    },
  };
}

function seedRow(overrides: Partial<IndexerRow> = {}): IndexerRow {
  return {
    id: randomUUID(),
    name: 'NZBGeek',
    protocol: 'newznab',
    definition: null,
    baseUrl: 'https://indexer.example.org/api',
    apiKey: 'seeded-ciphertext',
    categories: [5070],
    enabled: true,
    createdAt: new Date('2026-12-12T00:00:00Z'),
    health: null,
    ...overrides,
  };
}

const servers: Server[] = [];

const stubSearch: IndexerSearchService = {
  search: async () => ({ results: [], errors: [] }),
};

/** A solver-settings double that records every setUrl (#245). */
function createSolverStore(initial: string | null = null): {
  store: IndexerSolverSettingsStore;
  state: { url: string | null; setCalls: Array<string | null> };
} {
  const state = { url: initial, setCalls: [] as Array<string | null> };
  return {
    state,
    store: {
      async getUrl() {
        return state.url;
      },
      async setUrl(url: string | null) {
        state.setCalls.push(url);
        state.url = url;
      },
    },
  };
}

async function mount(
  store: IndexerStore,
  search: IndexerSearchService = stubSearch,
  fetchImpl?: HttpFetch,
  solver: IndexerSolverSettingsStore = createSolverStore().store,
): Promise<string> {
  const service = createIndexerService({ store, credentialKey: TEST_KEY, fetchImpl });
  const app = express();
  app.use(express.json());
  app.use('/indexers', indexerRoutes({ service, search, solver }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

/** POSTs a JSON body to the /indexers mount. Return type intentionally
 * inferred: the express `Response` import shadows the global fetch one. */
async function postIndexer(baseUrl: string, body: unknown) {
  return fetch(`${baseUrl}/indexers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('indexer config routes (issue #76)', () => {
  it('lists indexers as DTOs and never exposes the API key', async () => {
    const row = seedRow();
    const url = await mount(createFakeStore([row]));
    const res = await fetch(`${url}/indexers`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual([
      {
        id: row.id,
        name: 'NZBGeek',
        protocol: 'newznab',
        definition: null,
        baseUrl: 'https://indexer.example.org/api',
        categories: [5070],
        enabled: true,
        createdAt: '2026-12-12T00:00:00.000Z',
        health: null,
      },
    ]);
    expect(JSON.stringify(body)).not.toContain('apiKey');
  });

  it('lists the built-in scraper definitions (#244)', async () => {
    const url = await mount(createFakeStore());
    const res = await fetch(`${url}/indexers/definitions`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<Record<string, unknown>>;
    expect(Array.isArray(body)).toBe(true);
    // Slice F (#246) adds definitions; the proof definition is the stable
    // anchor, so the assertion is contain-equal rather than a full match.
    expect(body).toContainEqual({
      id: 'proof-table',
      displayName: 'Proof Table (framework fixture)',
      format: 'html',
      defaultBaseUrl: 'https://proof.example.org',
    });
  });

  it('creates with 201, applies request defaults, and normalizes the URL', async () => {
    const url = await mount(createFakeStore());
    const res = await postIndexer(url, {
      name: '  Torznab One  ',
      protocol: 'torznab',
      baseUrl: 'https://t.example.org/',
      apiKey: SECRET,
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      name: string;
      baseUrl: string;
      categories: number[];
      enabled: boolean;
    };
    expect(body.name).toBe('Torznab One');
    expect(body.baseUrl).toBe('https://t.example.org');
    expect(body.categories).toEqual([]);
    expect(body.enabled).toBe(true);
    expect(JSON.stringify(body)).not.toContain(SECRET);
  });

  it('rejects invalid bodies with 400 invalid_request', async () => {
    const url = await mount(createFakeStore());
    for (const invalid of [
      // Unknown protocol (schema enum)
      { ...BASE_REQUEST, protocol: 'torrent' },
      // Non-positive category id
      { ...BASE_REQUEST, categories: [-1] },
      // Whitespace-only name (trim + min(1))
      { ...BASE_REQUEST, name: '   ' },
      // Missing baseUrl
      { name: 'X', protocol: 'torznab', apiKey: SECRET },
    ]) {
      const bad = await postIndexer(url, invalid);
      expect(bad.status).toBe(400);
      await expect(bad.json()).resolves.toEqual({ error: 'invalid_request' });
    }
  });

  it('creates a public indexer without an API key with 201', async () => {
    const url = await mount(createFakeStore());
    const res = await postIndexer(url, { ...BASE_REQUEST, apiKey: undefined });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ name: 'NZBGeek' });
    expect(JSON.stringify(body)).not.toContain('apiKey');
  });

  it('creates an rss indexer with a query-bearing feed URL', async () => {
    const url = await mount(createFakeStore());
    const res = await postIndexer(url, {
      name: 'Public Feed',
      protocol: 'rss',
      baseUrl: 'https://rss.example.org/feed?cat=5040',
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({
      name: 'Public Feed',
      protocol: 'rss',
      // Query parameters survive for feed URLs (#243).
      baseUrl: 'https://rss.example.org/feed?cat=5040',
      categories: [],
      enabled: true,
    });
    expect(JSON.stringify(body)).not.toContain('apiKey');
  });

  it('refuses query parameters on non-rss base URLs', async () => {
    const url = await mount(createFakeStore());
    const res = await postIndexer(url, {
      ...BASE_REQUEST,
      baseUrl: 'https://indexer.example.org/api?x=1',
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
  });

  it('answers 409 name_conflict on duplicate names', async () => {
    const url = await mount(createFakeStore());
    const first = await postIndexer(url, BASE_REQUEST);
    expect(first.status).toBe(201);
    const second = await postIndexer(url, { ...BASE_REQUEST, protocol: 'torznab' });
    expect(second.status).toBe(409);
    await expect(second.json()).resolves.toEqual({ error: 'name_conflict' });
  });

  it('updates with 200 and 404s on unknown ids', async () => {
    const url = await mount(createFakeStore());
    const created = await postIndexer(url, BASE_REQUEST);
    const { id } = (await created.json()) as { id: string };

    const updated = await fetch(`${url}/indexers/${id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...BASE_REQUEST, name: 'Renamed', enabled: false }),
    });
    expect(updated.status).toBe(200);
    await expect(updated.json()).resolves.toMatchObject({ name: 'Renamed', enabled: false });

    // A well-formed but unknown uuid: Postgres accepts the shape and the
    // store answers not_found. A non-uuid param is rejected with 400
    // before the store — see the guard test below (#291).
    const missing = await fetch(`${url}/indexers/${randomUUID()}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(BASE_REQUEST),
    });
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('deletes with 204 and 404s on unknown ids', async () => {
    const url = await mount(createFakeStore());
    const created = await postIndexer(url, BASE_REQUEST);
    const { id } = (await created.json()) as { id: string };

    const deleted = await fetch(`${url}/indexers/${id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(204);

    const missing = await fetch(`${url}/indexers/${randomUUID()}`, { method: 'DELETE' });
    expect(missing.status).toBe(404);
  });

  it('rejects non-uuid ids with 400 before the store is touched (issue #291)', async () => {
    const store = createFakeStore([seedRow()]);
    const getById = vi.spyOn(store, 'getById');
    const url = await mount(store);

    const requests = [
      ['PUT', '/indexers/not-a-uuid', JSON.stringify(BASE_REQUEST)],
      ['DELETE', '/indexers/not-a-uuid', undefined],
      ['POST', '/indexers/not-a-uuid/test', undefined],
    ] as const;
    for (const [method, path, body] of requests) {
      const res = await fetch(`${url}${path}`, {
        method,
        ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body }),
      });
      expect(res.status, `${method} ${path}`).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(getById).not.toHaveBeenCalled();
  });
});

describe('POST /indexers/search (issue #78)', () => {
  const RELEASE = {
    title: 'Abbott Elementary S01E02 1080p WEB-DD',
    size: 356517240,
    seeders: 23,
    leechers: null,
    downloadUrl: 'https://fixture.example/dl/a.torrent',
    guid: 'hash-a1',
    category: 5040,
  };

  it('passes a validated request to the search service and returns its outcome', async () => {
    const seen: unknown[] = [];
    const search: IndexerSearchService = {
      search: async (request) => {
        seen.push(request);
        return { results: [RELEASE], errors: [] };
      },
    };
    const url = await mount(createFakeStore(), search);
    const res = await fetch(`${url}/indexers/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'Abbott Elementary S01E02', mediaType: 'tv', limit: 5 }),
    });
    expect(res.status).toBe(200);
    expect(seen).toEqual([{ query: 'Abbott Elementary S01E02', mediaType: 'tv', limit: 5 }]);
    await expect(res.json()).resolves.toEqual({ results: [RELEASE], errors: [] });
  });

  it('rejects invalid bodies with 400 invalid_request', async () => {
    const url = await mount(createFakeStore());
    for (const invalid of [
      // Missing mediaType
      { query: 'Abbott S01E02' },
      // Whitespace-only query (trim + min(1))
      { query: '   ', mediaType: 'tv' },
      // limit must be a positive int
      { query: 'q', mediaType: 'tv', limit: 0 },
    ]) {
      const bad = await fetch(`${url}/indexers/search`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(invalid),
      });
      expect(bad.status).toBe(400);
      await expect(bad.json()).resolves.toEqual({ error: 'invalid_request' });
    }
  });

  it('maps service errors to their status and static code', async () => {
    const search: IndexerSearchService = {
      search: async () => {
        throw new IndexerError(400, 'unsupported_media_type');
      },
    };
    const url = await mount(createFakeStore(), search);
    const res = await fetch(`${url}/indexers/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'q', mediaType: 'games' }),
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'unsupported_media_type' });
  });
});

describe('POST /indexers/:id/test (issue #79)', () => {
  const EMPTY_FEED =
    '<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>fixture</title></channel></rss>';

  const feedFetch: HttpFetch = async () => ({
    status: 200,
    headers: { get: () => null },
    json: async () => ({}),
    text: async () => EMPTY_FEED,
  });

  it('returns the probe outcome and persists it as the row health', async () => {
    // Ids are uuids like the real store's defaultRandom: the route guards
    // reject non-uuid params with 400 before the service (#291).
    const id = randomUUID();
    const store = createFakeStore([
      seedRow({
        id,
        apiKey: encryptSecret(TEST_KEY, SECRET),
      }),
    ]);
    const url = await mount(store, stubSearch, feedFetch);
    const res = await fetch(`${url}/indexers/${id}/test`, { method: 'POST' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, name: 'NZBGeek' });

    const row = await store.getById(id);
    if (!row?.health) throw new Error('expected the health outcome to persist');
    expect(row.health).toMatchObject({
      ok: true,
      name: 'NZBGeek',
      checkedAt: expect.any(String),
    });
  });

  it('probes an rss indexer by fetching its feed URL verbatim', async () => {
    const captured: string[] = [];
    const id = randomUUID();
    const store = createFakeStore([
      seedRow({
        id,
        name: 'Public Feed',
        protocol: 'rss',
        baseUrl: 'https://rss.example.org/feed',
        apiKey: null,
        categories: [],
      }),
    ]);
    const url = await mount(store, stubSearch, async (fetchUrl) => {
      captured.push(fetchUrl);
      return {
        status: 200,
        headers: { get: () => null },
        json: async () => ({}),
        text: async () => EMPTY_FEED,
      };
    });
    const res = await fetch(`${url}/indexers/${id}/test`, { method: 'POST' });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true, name: 'Public Feed' });
    // Verbatim (#243): no api path and no wire parameters are appended.
    expect(captured).toEqual(['https://rss.example.org/feed']);
  });

  it('404s unknown ids', async () => {
    const url = await mount(createFakeStore(), stubSearch, feedFetch);
    // A well-formed but unknown uuid — a non-uuid param is rejected with
    // 400 before the store (issue #291).
    const res = await fetch(`${url}/indexers/${randomUUID()}/test`, { method: 'POST' });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });
});

describe('GET/PUT /indexers/solver (#245)', () => {
  it('reports the stored solver URL — null when disabled', async () => {
    const disabled = await mount(createFakeStore());
    const res = await fetch(`${disabled}/indexers/solver`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ url: null });

    const configured = await mount(
      createFakeStore(),
      stubSearch,
      undefined,
      createSolverStore('http://solver.example.org:8191').store,
    );
    const stored = await fetch(`${configured}/indexers/solver`);
    await expect(stored.json()).resolves.toEqual({ url: 'http://solver.example.org:8191' });
  });

  it('stores a normalized URL on PUT — and is never read as an indexer id', async () => {
    const { store, state } = createSolverStore();
    const url = await mount(createFakeStore(), stubSearch, undefined, store);
    const res = await fetch(`${url}/indexers/solver`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      // A trailing slash normalizes away (the indexer-URL posture).
      body: JSON.stringify({ url: 'http://solver.example.org:8191/' }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ url: 'http://solver.example.org:8191' });
    expect(state.setCalls).toEqual(['http://solver.example.org:8191']);
  });

  it('disables the solver on a null url', async () => {
    const { store, state } = createSolverStore('http://solver.example.org:8191');
    const url = await mount(createFakeStore(), stubSearch, undefined, store);
    const res = await fetch(`${url}/indexers/solver`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: null }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ url: null });
    expect(state.setCalls).toEqual([null]);
  });

  it('applies the indexer URL SSRF posture to the solver URL', async () => {
    const { store } = createSolverStore();
    const url = await mount(createFakeStore(), stubSearch, undefined, store);
    for (const invalid of [
      // Embedded userinfo
      { url: 'http://user:pass@solver.example.org' },
      // Query parameters
      { url: 'http://solver.example.org/?x=1' },
      // Fragments
      { url: 'http://solver.example.org/#top' },
    ]) {
      const res = await fetch(`${url}/indexers/solver`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(invalid),
      });
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
  });

  it('rejects invalid bodies with 400 invalid_request', async () => {
    const url = await mount(createFakeStore());
    for (const invalid of [
      // Missing url
      {},
      // Non-string url
      { url: 8191 },
    ]) {
      const res = await fetch(`${url}/indexers/solver`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(invalid),
      });
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
  });
});