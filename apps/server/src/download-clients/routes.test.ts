import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { encryptSecret } from '../lib/crypto.js';
import type { HttpFetch } from '../media-servers/clients.js';
import { createDownloadClientService } from './service.js';
import { downloadClientRoutes } from './routes.js';
import type { DownloadClientRow, DownloadClientStore } from './store.js';
import type { DownloadAcquisitionDefaults } from '@mediarr/shared';
import {
  DOWNLOAD_DEFAULT_CLIENT_KEY_PREFIX,
  categoryKey,
  defaultCategoryFor,
  defaultClientKey,
  type DownloadDefaultsStore,
} from './settings.js';

const TEST_KEY = '1111111111111111111111111111111111111111111111111111111111111111';
const SECRET = '***';
const HASH = '0123456789abcdef0123456789abcdef01234567';

const BASE_REQUEST = {
  name: 'Home Transmission',
  type: 'transmission' as const,
  url: 'http://transmission.example.org:9091',
};

function createFakeStore(initial: DownloadClientRow[] = []): DownloadClientStore & {
  rows: DownloadClientRow[];
} {
  const rows = [...initial];
  return {
    rows,
    async list() {
      return [...rows];
    },
    async getById(id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async insert(row) {
      const created: DownloadClientRow = {
        id: randomUUID(),
        name: row.name,
        type: row.type,
        url: row.url,
        username: row.username,
        password: row.password,
        createdAt: new Date('2026-12-18T00:00:00Z'),
        health: null,
        seedRatioLimit: row.seedRatioLimit,
        seedLimitMinutes: row.seedLimitMinutes,
        remotePathMappings: row.remotePathMappings,
      };
      rows.push(created);
      return { ...created };
    },
    async update(id, patch) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return null;
      if (patch.name !== undefined) row.name = patch.name;
      if (patch.type !== undefined) row.type = patch.type;
      if (patch.url !== undefined) row.url = patch.url;
      if (patch.username !== undefined) row.username = patch.username;
      if (patch.password !== undefined) row.password = patch.password;
      if (patch.seedRatioLimit !== undefined) row.seedRatioLimit = patch.seedRatioLimit;
      if (patch.seedLimitMinutes !== undefined) row.seedLimitMinutes = patch.seedLimitMinutes;
      if (patch.remotePathMappings !== undefined) row.remotePathMappings = patch.remotePathMappings;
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

function seedRow(overrides: Partial<DownloadClientRow> = {}): DownloadClientRow {
  return {
    id: randomUUID(),
    name: 'Home Transmission',
    type: 'transmission',
    url: 'http://transmission.example.org:9091',
    username: null,
    password: null,
    createdAt: new Date('2026-12-18T00:00:00Z'),
    health: null,
    seedRatioLimit: null,
    seedLimitMinutes: null,
    remotePathMappings: [],
    ...overrides,
  };
}

/** In-memory stand-in for the settings-table acquisition-defaults store. */
function createFakeDefaultsStore(): DownloadDefaultsStore {
  const rows = new Map<string, string>();
  return {
    async getDefaults(): Promise<DownloadAcquisitionDefaults> {
      const defaultClients: DownloadAcquisitionDefaults['defaultClients'] = {
        tv: rows.get(defaultClientKey('tv')) ?? null,
        movies: rows.get(defaultClientKey('movies')) ?? null,
        music: rows.get(defaultClientKey('music')) ?? null,
        books: rows.get(defaultClientKey('books')) ?? null,
      };
      const categories: DownloadAcquisitionDefaults['categories'] = {
        tv: rows.get(categoryKey('tv')) ?? defaultCategoryFor('tv'),
        movies: rows.get(categoryKey('movies')) ?? defaultCategoryFor('movies'),
        music: rows.get(categoryKey('music')) ?? defaultCategoryFor('music'),
        books: rows.get(categoryKey('books')) ?? defaultCategoryFor('books'),
      };
      return { defaultClients, categories };
    },
    async setDefaultClient(moduleId, clientId) {
      const key = defaultClientKey(moduleId);
      if (clientId === null) {
        rows.delete(key);
      } else {
        rows.set(key, clientId);
      }
    },
    async setCategory(moduleId, category) {
      const key = categoryKey(moduleId);
      if (category === null) {
        rows.delete(key);
      } else {
        rows.set(key, category);
      }
    },
    async clearClientReferences(clientId) {
      for (const [key, value] of [...rows]) {
        if (key.startsWith(DOWNLOAD_DEFAULT_CLIENT_KEY_PREFIX) && value === clientId) {
          rows.delete(key);
        }
      }
    },
  };
}

const rpcOkBody = { result: 'success', arguments: { version: '4.0.6' } };
const rpcOk: HttpFetch = async () => ({
  status: 200,
  headers: { get: () => null },
  json: async () => rpcOkBody,
  text: async () => JSON.stringify(rpcOkBody),
});

const servers: Server[] = [];

async function mount(store: DownloadClientStore, fetchImpl: HttpFetch = rpcOk): Promise<string> {
  const service = createDownloadClientService({
    store,
    credentialKey: TEST_KEY,
    defaultsStore: createFakeDefaultsStore(),
    fetchImpl,
  });
  const app = express();
  app.use(express.json());
  app.use('/download-clients', downloadClientRoutes({ service }));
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

describe('download-client routes', () => {
  it('lists clients without exposing credentials', async () => {
    const store = createFakeStore([seedRow({ username: 'mediarr', password: encryptSecret(TEST_KEY, SECRET) })]);
    const base = await mount(store);
    const res = await fetch(`${base}/download-clients`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<Record<string, unknown>>;
    expect(body).toHaveLength(1);
    expect(body[0]!.username).toBe('mediarr');
    expect('password' in (body[0] ?? {})).toBe(false);
  });

  it('creates a client with 201 and rejects malformed bodies with 400', async () => {
    const store = createFakeStore();
    const base = await mount(store);
    const ok = await fetch(`${base}/download-clients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...BASE_REQUEST, username: 'mediarr', password: SECRET }),
    });
    expect(ok.status).toBe(201);
    const created = (await ok.json()) as Record<string, unknown>;
    expect(created.name).toBe('Home Transmission');
    expect('password' in created).toBe(false);

    const bad = await fetch(`${base}/download-clients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'transmission', url: 'http://host' }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'invalid_request' });

    const half = await fetch(`${base}/download-clients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...BASE_REQUEST, username: 'only' }),
    });
    expect(half.status).toBe(400);
    expect(await half.json()).toEqual({ error: 'credential_required' });
  });

  it('accepts the qBittorrent type on create', async () => {
    const store = createFakeStore();
    const base = await mount(store);
    const res = await fetch(`${base}/download-clients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Home qBittorrent',
        type: 'qbittorrent',
        url: 'http://qbittorrent.example.org:8080',
      }),
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as Record<string, unknown>;
    expect(created.type).toBe('qbittorrent');
    expect('password' in created).toBe(false);
  });

  it('tests unsaved configurations without persisting', async () => {
    const store = createFakeStore();
    const base = await mount(store);
    const res = await fetch(`${base}/download-clients/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(BASE_REQUEST),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: '4.0.6' });
    await expect(store.list()).resolves.toHaveLength(0);
  });

  it('updates and deletes stored clients', async () => {
    const store = createFakeStore([seedRow()]);
    const base = await mount(store);
    const id = store.rows[0]!.id;

    const updated = await fetch(`${base}/download-clients/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...BASE_REQUEST, name: 'Renamed' }),
    });
    expect(updated.status).toBe(200);
    expect(((await updated.json()) as Record<string, unknown>).name).toBe('Renamed');

    const missing = await fetch(`${base}/download-clients/${randomUUID()}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(BASE_REQUEST),
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'not_found' });

    const deleted = await fetch(`${base}/download-clients/${id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(204);
    const gone = await fetch(`${base}/download-clients/${id}`, { method: 'DELETE' });
    expect(gone.status).toBe(404);
  });

  it('tests a stored client and returns the probe result', async () => {
    const store = createFakeStore([seedRow()]);
    const base = await mount(store);
    const res = await fetch(`${base}/download-clients/${store.rows[0]!.id}/test`, {
      method: 'POST',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: '4.0.6' });
  });

  it('rejects non-uuid client ids with 400 before the store is touched (issue #291)', async () => {
    const store = createFakeStore([seedRow()]);
    const base = await mount(store);

    const requests = [
      ['DELETE', `/download-clients/not-a-uuid`, undefined],
      ['PUT', `/download-clients/not-a-uuid`, JSON.stringify(BASE_REQUEST)],
      ['POST', `/download-clients/not-a-uuid/test`, undefined],
      ['GET', `/download-clients/not-a-uuid/torrents`, undefined],
      ['POST', `/download-clients/not-a-uuid/torrents`, JSON.stringify({ link: 'magnet:?xt=x' })],
      ['POST', `/download-clients/not-a-uuid/torrents/${HASH}/pause`, undefined],
      ['POST', `/download-clients/not-a-uuid/torrents/${HASH}/resume`, undefined],
      ['DELETE', `/download-clients/not-a-uuid/torrents/${HASH}`, undefined],
    ] as const;
    for (const [method, path, body] of requests) {
      const res = await fetch(base + path, {
        method,
        ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body }),
      });
      expect(res.status, `${method} ${path}`).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    // The malformed id never reached the store — no row was touched.
    expect(store.rows).toHaveLength(1);
  });
});

describe('download-client torrent routes', () => {
  it('lists torrents for a stored client', async () => {
    const store = createFakeStore([seedRow()]);
    const fetchImpl: HttpFetch = async () => ({
      status: 200,
      headers: { get: () => null },
      json: async () => ({ result: 'success', arguments: { torrents: [] } }),
      text: async () => '{}',
    });
    const base = await mount(store, fetchImpl);
    const res = await fetch(`${base}/download-clients/${store.rows[0]!.id}/torrents`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('adds a torrent with 201 and validates the link', async () => {
    const store = createFakeStore([seedRow()]);
    const fetchImpl: HttpFetch = async () => ({
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        result: 'success',
        arguments: { 'torrent-added': { id: 1, name: 'Release', hashString: HASH } },
      }),
      text: async () => '{}',
    });
    const base = await mount(store, fetchImpl);
    const id = store.rows[0]!.id;

    const added = await fetch(`${base}/download-clients/${id}/torrents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ link: `magnet:?xt=urn:btih:${HASH}`, category: 'tv' }),
    });
    expect(added.status).toBe(201);
    expect(await added.json()).toEqual({ id: HASH, name: 'Release', duplicate: false });

    const badLink = await fetch(`${base}/download-clients/${id}/torrents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ link: 'ftp://host/f.torrent' }),
    });
    expect(badLink.status).toBe(400);
    expect(await badLink.json()).toEqual({ error: 'invalid_request' });

    const badBody = await fetch(`${base}/download-clients/${id}/torrents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category: 'tv' }),
    });
    expect(badBody.status).toBe(400);
  });

  it('pauses, resumes and removes torrents with 204', async () => {
    const store = createFakeStore([seedRow()]);
    const base = await mount(store);
    const id = store.rows[0]!.id;

    const paused = await fetch(
      `${base}/download-clients/${id}/torrents/${HASH}/pause`,
      { method: 'POST' },
    );
    expect(paused.status).toBe(204);
    const resumed = await fetch(
      `${base}/download-clients/${id}/torrents/${HASH}/resume`,
      { method: 'POST' },
    );
    expect(resumed.status).toBe(204);
    const removed = await fetch(`${base}/download-clients/${id}/torrents/${HASH}`, {
      method: 'DELETE',
    });
    expect(removed.status).toBe(204);

    const badId = await fetch(
      `${base}/download-clients/${id}/torrents/nope/pause`,
      { method: 'POST' },
    );
    expect(badId.status).toBe(400);
    expect(await badId.json()).toEqual({ error: 'invalid_request' });
  });

  it('404s torrent operations on an unknown client', async () => {
    const store = createFakeStore();
    const base = await mount(store);
    const res = await fetch(`${base}/download-clients/${randomUUID()}/torrents`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('maps upstream failures to 502 with a static code', async () => {
    const store = createFakeStore([seedRow()]);
    const fetchImpl: HttpFetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    const base = await mount(store, fetchImpl);
    const res = await fetch(`${base}/download-clients/${store.rows[0]!.id}/torrents`);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'unreachable' });
  });
});

describe('download-client defaults + seed routes (#33)', () => {
  it('round-trips seed limits through create, list and update', async () => {
    const store = createFakeStore();
    const base = await mount(store);
    const created = await fetch(`${base}/download-clients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...BASE_REQUEST, seedRatioLimit: 2.5, seedLimitMinutes: 300 }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as Record<string, unknown>;
    expect(createdBody.seedRatioLimit).toBe(2.5);
    expect(createdBody.seedLimitMinutes).toBe(300);

    const listed = (await (await fetch(`${base}/download-clients`)).json()) as Array<
      Record<string, unknown>
    >;
    expect(listed[0]!.seedRatioLimit).toBe(2.5);
    expect(listed[0]!.seedLimitMinutes).toBe(300);

    // Omitted fields keep the stored limits; null clears them.
    const kept = await fetch(`${base}/download-clients/${createdBody.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...BASE_REQUEST, name: 'Renamed' }),
    });
    expect(((await kept.json()) as Record<string, unknown>).seedRatioLimit).toBe(2.5);
    const cleared = await fetch(`${base}/download-clients/${createdBody.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...BASE_REQUEST, seedRatioLimit: null, seedLimitMinutes: null }),
    });
    const clearedBody = (await cleared.json()) as Record<string, unknown>;
    expect(clearedBody.seedRatioLimit).toBeNull();
    expect(clearedBody.seedLimitMinutes).toBeNull();
  });

  it('reads effective acquisition defaults', async () => {
    const base = await mount(createFakeStore());
    const res = await fetch(`${base}/download-clients/defaults`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      defaultClients: { tv: null, movies: null, music: null, books: null },
      categories: { tv: 'tv', movies: 'movies', music: 'music', books: 'books' },
    });
  });

  it('PUT /defaults is not captured by the client-update route', async () => {
    // If route ordering regressed, PUT /defaults would hit PUT /:id with
    // id 'defaults' and fail DOWNLOAD_CLIENT_REQUEST parsing with 400.
    const store = createFakeStore([seedRow()]);
    const base = await mount(store);
    const res = await fetch(`${base}/download-clients/defaults`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categories: { tv: 'sonarr' } }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { categories: { tv: string } }).categories.tv).toBe('sonarr');
    // The client row is untouched — the update route never saw the id.
    expect(store.rows[0]!.name).toBe('Home Transmission');
  });

  it('validates defaults bodies with the shared codes', async () => {
    const store = createFakeStore([seedRow()]);
    const base = await mount(store);
    const id = store.rows[0]!.id;

    const set = await fetch(`${base}/download-clients/defaults`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultClients: { tv: id } }),
    });
    expect(set.status).toBe(200);
    expect(
      ((await set.json()) as { defaultClients: { tv: string | null } }).defaultClients.tv,
    ).toBe(id);

    const unknownClient = await fetch(`${base}/download-clients/defaults`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultClients: { tv: randomUUID() } }),
    });
    expect(unknownClient.status).toBe(400);
    expect(await unknownClient.json()).toEqual({ error: 'not_found' });

    const badCategory = await fetch(`${base}/download-clients/defaults`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categories: { tv: 'movies' } }),
    });
    expect(badCategory.status).toBe(400);
    expect(await badCategory.json()).toEqual({ error: 'invalid_request' });

    const badBody = await fetch(`${base}/download-clients/defaults`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultClients: { tv: 42 } }),
    });
    expect(badBody.status).toBe(400);
    expect(await badBody.json()).toEqual({ error: 'invalid_request' });
  });
});

describe('remote path mapping routes (#336)', () => {
  it('round-trips mappings through create, list and update', async () => {
    const store = createFakeStore();
    const base = await mount(store);
    const created = await fetch(`${base}/download-clients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...BASE_REQUEST,
        remotePathMappings: [{ clientPath: '/downloads/', serverPath: '/data/torrents' }],
      }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as Record<string, unknown>;
    // The service normalizes on the way in: trailing separators are stripped.
    expect(createdBody.remotePathMappings).toEqual([
      { clientPath: '/downloads', serverPath: '/data/torrents' },
    ]);

    const listed = (await (await fetch(`${base}/download-clients`)).json()) as Array<
      Record<string, unknown>
    >;
    expect(listed[0]!.remotePathMappings).toEqual([
      { clientPath: '/downloads', serverPath: '/data/torrents' },
    ]);

    // An omitted list keeps the stored one; an empty array clears it.
    const kept = await fetch(`${base}/download-clients/${createdBody.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...BASE_REQUEST, name: 'Renamed' }),
    });
    expect(((await kept.json()) as Record<string, unknown>).remotePathMappings).toEqual([
      { clientPath: '/downloads', serverPath: '/data/torrents' },
    ]);
    const cleared = await fetch(`${base}/download-clients/${createdBody.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...BASE_REQUEST, remotePathMappings: [] }),
    });
    expect(((await cleared.json()) as Record<string, unknown>).remotePathMappings).toEqual([]);
  });

  it('rejects malformed mapping entries with the shared invalid_request code', async () => {
    const base = await mount(createFakeStore());
    const res = await fetch(`${base}/download-clients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...BASE_REQUEST,
        remotePathMappings: [{ clientPath: 'downloads', serverPath: '/data' }],
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_request' });
  });
});