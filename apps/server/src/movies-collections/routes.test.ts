import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { MovieCollectionAdminStore } from './store.js';
import { moviesCollectionRoutes } from './routes.js';

const servers: Server[] = [];

const COLLECTION_ID = '3f1a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8';

function fakeStore(
  overrides: Partial<MovieCollectionAdminStore> = {},
): MovieCollectionAdminStore {
  return {
    setMonitored: vi.fn().mockResolvedValue({
      id: COLLECTION_ID,
      tmdbId: 2344,
      name: 'Matrix Collection',
      monitored: false,
    }),
    ...overrides,
  };
}

async function mount(store: MovieCollectionAdminStore): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use('/movies', moviesCollectionRoutes({ store }));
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

describe('PUT /movies/collections/:collectionId/monitored', () => {
  it('answers 200 with the updated collection summary', async () => {
    const store = fakeStore();
    const url = await mount(store);
    const res = await fetch(`${url}/movies/collections/${COLLECTION_ID}/monitored`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ monitored: false }),
    });

    expect(res.status).toBe(200);
    expect(store.setMonitored).toHaveBeenCalledWith(COLLECTION_ID, false);
    await expect(res.json()).resolves.toEqual({
      id: COLLECTION_ID,
      tmdbId: 2344,
      name: 'Matrix Collection',
      monitored: false,
    });
  });

  it('rejects a non-uuid collection id with 400 before touching the store', async () => {
    const store = fakeStore();
    const url = await mount(store);
    const res = await fetch(`${url}/movies/collections/not-a-uuid/monitored`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ monitored: true }),
    });

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    expect(store.setMonitored).not.toHaveBeenCalled();
  });

  it('rejects a missing or non-boolean monitored with 400', async () => {
    const store = fakeStore();
    const url = await mount(store);
    for (const body of [undefined, JSON.stringify({}), JSON.stringify({ monitored: 'yes' })]) {
      const res = await fetch(`${url}/movies/collections/${COLLECTION_ID}/monitored`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(store.setMonitored).not.toHaveBeenCalled();
  });

  it('answers 404 when no such collection exists', async () => {
    const store = fakeStore({ setMonitored: vi.fn().mockResolvedValue(null) });
    const url = await mount(store);
    const res = await fetch(`${url}/movies/collections/${COLLECTION_ID}/monitored`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ monitored: true }),
    });

    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });
});