import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { createMusicManagementService } from './service.js';
import { musicManagementRoutes } from './routes.js';
import type { MusicAdminStore } from './store.js';

const servers: Server[] = [];

/** In-memory stand-in mirroring the real store's write-what-exists contract. */
function createFakeStore(): MusicAdminStore & {
  artists: Map<string, boolean>;
  albums: Map<string, boolean>;
} {
  const artists = new Map<string, boolean>();
  const albums = new Map<string, boolean>();
  return {
    artists,
    albums,
    async setArtistMonitored(id, monitored) {
      if (!artists.has(id)) return false;
      artists.set(id, monitored);
      return true;
    },
    async setAlbumMonitored(id, monitored) {
      if (!albums.has(id)) return false;
      albums.set(id, monitored);
      return true;
    },
    async getAlbum(id) {
      return albums.has(id) ? { id } : null;
    },
  };
}

async function mount(store: ReturnType<typeof createFakeStore>): Promise<string> {
  const service = createMusicManagementService({ store });
  const app = express();
  app.use(express.json());
  // Mirrors the app.ts mount shape: the router owns the
  // /artists/:artistId/... and /albums/:albumId/... paths under /api/v1/music.
  app.use('/music', musicManagementRoutes({ service }));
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

// Real UUIDs: the routes validate the param against z.string().uuid()
// before the service ever sees it.
const ARTIST_ID = randomUUID();
const ALBUM_ID = randomUUID();

// Deliberately un-annotated: the express `Response` imported above shadows
// the global fetch response type, so inference keeps the two apart.
function put(url: string, body: unknown) {
  return fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('PUT /music/artists/:artistId/monitored', () => {
  it('toggles monitoring and round-trips through the store', async () => {
    const store = createFakeStore();
    store.artists.set(ARTIST_ID, true);
    const url = await mount(store);

    const res = await put(`${url}/music/artists/${ARTIST_ID}/monitored`, { monitored: false });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ artistId: ARTIST_ID, monitored: false });
    expect(store.artists.get(ARTIST_ID)).toBe(false);
  });

  it('answers 404 artist_not_found for unknown artists', async () => {
    const url = await mount(createFakeStore());

    const res = await put(`${url}/music/artists/${ARTIST_ID}/monitored`, { monitored: false });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'artist_not_found' });
  });

  it('rejects malformed ids and bodies with 400 invalid_request', async () => {
    const store = createFakeStore();
    store.artists.set(ARTIST_ID, true);
    const url = await mount(store);

    const badId = await put(`${url}/music/artists/not-a-uuid/monitored`, { monitored: false });
    expect(badId.status).toBe(400);
    await expect(badId.json()).resolves.toEqual({ error: 'invalid_request' });

    for (const body of [{}, { monitored: 'yes' }, { monitored: 1 }, { monitored: null }]) {
      const res = await put(`${url}/music/artists/${ARTIST_ID}/monitored`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(store.artists.get(ARTIST_ID)).toBe(true);
  });
});

describe('PUT /music/albums/:albumId/monitored', () => {
  it('toggles monitoring and round-trips through the store', async () => {
    const store = createFakeStore();
    store.albums.set(ALBUM_ID, true);
    const url = await mount(store);

    const res = await put(`${url}/music/albums/${ALBUM_ID}/monitored`, { monitored: false });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ albumId: ALBUM_ID, monitored: false });
    expect(store.albums.get(ALBUM_ID)).toBe(false);
  });

  it('answers 404 album_not_found for unknown albums', async () => {
    const url = await mount(createFakeStore());

    const res = await put(`${url}/music/albums/${ALBUM_ID}/monitored`, { monitored: false });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'album_not_found' });
  });

  it('rejects malformed ids and bodies with 400 invalid_request', async () => {
    const store = createFakeStore();
    store.albums.set(ALBUM_ID, true);
    const url = await mount(store);

    const badId = await put(`${url}/music/albums/not-a-uuid/monitored`, { monitored: false });
    expect(badId.status).toBe(400);
    await expect(badId.json()).resolves.toEqual({ error: 'invalid_request' });

    for (const body of [{}, { monitored: 'yes' }, { monitored: 1 }, { monitored: null }]) {
      const res = await put(`${url}/music/albums/${ALBUM_ID}/monitored`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(store.albums.get(ALBUM_ID)).toBe(true);
  });
});