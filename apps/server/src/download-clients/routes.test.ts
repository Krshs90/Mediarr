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
    ...overrides,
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
  const service = createDownloadClientService({ store, credentialKey: TEST_KEY, fetchImpl });
  const app = express();
  app.use(express.json());
  app.use('/download-clients', downloadClientRoutes({ service }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0);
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