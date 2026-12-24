import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { createMovieManagementService } from './service.js';
import { movieManagementRoutes } from './routes.js';
import type { MovieAdminRow, MovieAdminStore } from './store.js';

const servers: Server[] = [];

/** In-memory stand-in mirroring the real store's guarded tmdb-id write. */
function createFakeStore(
  initial: MovieAdminRow[] = [],
): MovieAdminStore & { state: Map<string, MovieAdminRow> } {
  const state = new Map<string, MovieAdminRow>(initial.map((row) => [row.id, { ...row }]));
  return {
    state,
    async getMovie(id) {
      return state.get(id) ?? null;
    },
    async setMonitored(id, monitored) {
      const row = state.get(id);
      if (row === undefined) return false;
      state.set(id, { ...row, monitored });
      return true;
    },
    // Mirrors the real store's #38 contract: conflict check first (unique
    // index), then the previous-match guard; the transaction is invisible
    // at this level.
    async setTmdbId(id, tmdbId, previousTmdbId) {
      for (const [otherId, row] of state) {
        if (otherId !== id && row.tmdbId === tmdbId) {
          return { status: 'conflict' };
        }
      }
      const target = state.get(id);
      if (target === undefined || target.tmdbId !== previousTmdbId) {
        return { status: 'stale' };
      }
      state.set(id, { ...target, tmdbId });
      return { status: 'set' };
    },
  };
}

async function mount(store: ReturnType<typeof createFakeStore>): Promise<string> {
  const service = createMovieManagementService({ store });
  const app = express();
  app.use(express.json());
  // Mirrors the app.ts mount shape: the router owns the /:movieId/... paths
  // under /api/v1/movies.
  app.use('/movies', movieManagementRoutes({ service }));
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

// Real UUIDs: the routes validate the param against z.uuid() before the
// service ever sees it.
const MOVIE_ID = randomUUID();
const OTHER_MOVIE_ID = randomUUID();

// Deliberately un-annotated: the express `Response` imported above shadows
// the global fetch response type, so inference keeps the two apart.
function put(url: string, body: unknown) {
  return fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('PUT /movies/:movieId/monitored', () => {
  it('toggles monitoring and round-trips through the store', async () => {
    const store = createFakeStore([
      { id: MOVIE_ID, tmdbId: 603, monitored: true },
    ]);
    const url = await mount(store);

    const res = await put(`${url}/movies/${MOVIE_ID}/monitored`, { monitored: false });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ movieId: MOVIE_ID, monitored: false });
    expect(store.state.get(MOVIE_ID)?.monitored).toBe(false);
  });

  it('answers 404 movie_not_found for unknown movies', async () => {
    const url = await mount(createFakeStore());
    const res = await put(`${url}/movies/${MOVIE_ID}/monitored`, { monitored: false });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'movie_not_found' });
  });

  it('rejects malformed bodies with 400 invalid_request', async () => {
    const store = createFakeStore([{ id: MOVIE_ID, tmdbId: null, monitored: true }]);
    const url = await mount(store);

    for (const body of [{}, { monitored: 'yes' }, { monitored: 1 }, { monitored: null }]) {
      const res = await put(`${url}/movies/${MOVIE_ID}/monitored`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(store.state.get(MOVIE_ID)?.monitored).toBe(true);
  });

  it('rejects a non-uuid movie id with 400 invalid_request', async () => {
    const url = await mount(createFakeStore());
    const res = await put(`${url}/movies/not-a-uuid/monitored`, { monitored: false });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
  });
});

describe('PUT /movies/:movieId/tmdb-id', () => {
  it('adopts a provider id for a title-only movie', async () => {
    const store = createFakeStore([{ id: MOVIE_ID, tmdbId: null, monitored: true }]);
    const url = await mount(store);

    const res = await put(`${url}/movies/${MOVIE_ID}/tmdb-id`, { tmdbId: 603 });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ movieId: MOVIE_ID, tmdbId: 603 });
    expect(store.state.get(MOVIE_ID)?.tmdbId).toBe(603);
  });

  it('is an idempotent no-op for the same provider id', async () => {
    const store = createFakeStore([{ id: MOVIE_ID, tmdbId: 603, monitored: true }]);
    const url = await mount(store);

    const res = await put(`${url}/movies/${MOVIE_ID}/tmdb-id`, { tmdbId: 603 });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ movieId: MOVIE_ID, tmdbId: 603 });
    expect(store.state.get(MOVIE_ID)?.tmdbId).toBe(603);
  });

  it('replaces a wrong match directly — no replace flag in the movie flow', async () => {
    const store = createFakeStore([{ id: MOVIE_ID, tmdbId: 1396, monitored: true }]);
    const url = await mount(store);

    const res = await put(`${url}/movies/${MOVIE_ID}/tmdb-id`, { tmdbId: 603 });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ movieId: MOVIE_ID, tmdbId: 603 });
    expect(store.state.get(MOVIE_ID)?.tmdbId).toBe(603);
  });

  it('answers 409 tmdb_id_conflict when another movie holds the id', async () => {
    const store = createFakeStore([
      { id: OTHER_MOVIE_ID, tmdbId: 603, monitored: true },
      { id: MOVIE_ID, tmdbId: null, monitored: true },
    ]);
    const url = await mount(store);

    const res = await put(`${url}/movies/${MOVIE_ID}/tmdb-id`, { tmdbId: 603 });
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toEqual({ error: 'tmdb_id_conflict' });
    expect(store.state.get(MOVIE_ID)?.tmdbId).toBeNull();
  });

  it('answers 404 movie_not_found for unknown movies', async () => {
    const url = await mount(createFakeStore());
    const res = await put(`${url}/movies/${MOVIE_ID}/tmdb-id`, { tmdbId: 603 });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'movie_not_found' });
  });

  it('rejects malformed bodies with 400 invalid_request', async () => {
    const store = createFakeStore([{ id: MOVIE_ID, tmdbId: null, monitored: true }]);
    const url = await mount(store);

    for (const body of [
      {},
      { tmdbId: 'x' },
      { tmdbId: 0 },
      { tmdbId: -5 },
      { tmdbId: 1.5 },
      // Above the integer column's bound.
      { tmdbId: 2_147_483_648 },
    ]) {
      const res = await put(`${url}/movies/${MOVIE_ID}/tmdb-id`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(store.state.get(MOVIE_ID)?.tmdbId).toBeNull();
  });

  it('rejects a non-uuid movie id with 400 invalid_request', async () => {
    const url = await mount(createFakeStore());
    const res = await put(`${url}/movies/not-a-uuid/tmdb-id`, { tmdbId: 603 });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
  });
});