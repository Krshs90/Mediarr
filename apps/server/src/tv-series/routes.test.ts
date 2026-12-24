import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { createTvSeriesService } from './service.js';
import { tvSeriesRoutes } from './routes.js';
import type { TvSeriesAdminRow, TvSeriesAdminStore } from './store.js';

const servers: Server[] = [];

/** In-memory stand-in mirroring the real store's conflict-checked adoption. */
function createFakeStore(
  initial: TvSeriesAdminRow[] = [],
): TvSeriesAdminStore & { state: Map<string, TvSeriesAdminRow> } {
  const state = new Map<string, TvSeriesAdminRow>(initial.map((row) => [row.id, { ...row }]));
  return {
    state,
    async getSeries(id) {
      return state.get(id) ?? null;
    },
    async setMonitored(id, monitored) {
      const row = state.get(id);
      if (row === undefined) return false;
      state.set(id, { ...row, monitored });
      return true;
    },
    async adoptSeriesTmdbId(id, tmdbId) {
      const target = state.get(id);
      if (target === undefined || target.tmdbId !== null) return false;
      for (const [otherId, row] of state) {
        if (otherId !== id && row.tmdbId === tmdbId) return false;
      }
      state.set(id, { ...target, tmdbId });
      return true;
    },
    // Mirrors the real store's #131 guarded replacement; the purge/reset
    // side effects are invisible at this level.
    async replaceTmdbId(id, oldTmdbId, newTmdbId) {
      const target = state.get(id);
      if (target === undefined || target.tmdbId !== oldTmdbId) {
        return { status: 'stale' };
      }
      for (const [otherId, row] of state) {
        if (otherId !== id && row.tmdbId === newTmdbId) {
          return { status: 'conflict' };
        }
      }
      state.set(id, { ...target, tmdbId: newTmdbId });
      return { status: 'replaced', purged: 0, retained: 0 };
    },
  };
}

async function mount(store: ReturnType<typeof createFakeStore>): Promise<string> {
  const service = createTvSeriesService({ store });
  const app = express();
  app.use(express.json());
  // Mirrors the app.ts mount shape: the router owns the /series/... paths.
  app.use('/tv', tvSeriesRoutes({ service }));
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
const SERIES_ID = randomUUID();
const OTHER_SERIES_ID = randomUUID();

// Deliberately un-annotated: the express `Response` imported above shadows
// the global fetch response type, so inference keeps the two apart.
function put(url: string, body: unknown) {
  return fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('PUT /tv/series/:seriesId/monitored', () => {
  it('toggles monitoring and round-trips through the store', async () => {
    const store = createFakeStore([
      { id: SERIES_ID, tmdbId: 97727, monitored: true },
    ]);
    const url = await mount(store);

    const res = await put(`${url}/tv/series/${SERIES_ID}/monitored`, { monitored: false });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ seriesId: SERIES_ID, monitored: false });
    expect(store.state.get(SERIES_ID)?.monitored).toBe(false);
  });

  it('answers 404 series_not_found for unknown series', async () => {
    const url = await mount(createFakeStore());
    const res = await put(`${url}/tv/series/${SERIES_ID}/monitored`, { monitored: false });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'series_not_found' });
  });

  it('rejects malformed bodies with 400 invalid_request', async () => {
    const store = createFakeStore([{ id: SERIES_ID, tmdbId: null, monitored: true }]);
    const url = await mount(store);

    for (const body of [{}, { monitored: 'yes' }, { monitored: 1 }, { monitored: null }]) {
      const res = await put(`${url}/tv/series/${SERIES_ID}/monitored`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(store.state.get(SERIES_ID)?.monitored).toBe(true);
  });

  it('rejects a non-uuid series id with 400 invalid_request', async () => {
    const url = await mount(createFakeStore());
    const res = await put(`${url}/tv/series/not-a-uuid/monitored`, { monitored: false });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
  });
});

describe('PUT /tv/series/:seriesId/tmdb-id', () => {
  it('adopts a provider id for a title-only series', async () => {
    const store = createFakeStore([{ id: SERIES_ID, tmdbId: null, monitored: true }]);
    const url = await mount(store);

    const res = await put(`${url}/tv/series/${SERIES_ID}/tmdb-id`, { tmdbId: 97727 });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      seriesId: SERIES_ID,
      tmdbId: 97727,
      purged: 0,
      retained: 0,
    });
    expect(store.state.get(SERIES_ID)?.tmdbId).toBe(97727);
  });

  it('is an idempotent no-op for the same provider id', async () => {
    const store = createFakeStore([{ id: SERIES_ID, tmdbId: 97727, monitored: true }]);
    const url = await mount(store);

    const res = await put(`${url}/tv/series/${SERIES_ID}/tmdb-id`, { tmdbId: 97727 });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      seriesId: SERIES_ID,
      tmdbId: 97727,
      purged: 0,
      retained: 0,
    });
    expect(store.state.get(SERIES_ID)?.tmdbId).toBe(97727);
  });

  it('answers 409 already_matched for a different provider id', async () => {
    const store = createFakeStore([{ id: SERIES_ID, tmdbId: 1396, monitored: true }]);
    const url = await mount(store);

    const res = await put(`${url}/tv/series/${SERIES_ID}/tmdb-id`, { tmdbId: 97727 });
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toEqual({ error: 'already_matched' });
    expect(store.state.get(SERIES_ID)?.tmdbId).toBe(1396);
  });

  it('answers 409 tmdb_id_conflict when another series holds the id', async () => {
    const store = createFakeStore([
      { id: OTHER_SERIES_ID, tmdbId: 97727, monitored: true },
      { id: SERIES_ID, tmdbId: null, monitored: true },
    ]);
    const url = await mount(store);

    const res = await put(`${url}/tv/series/${SERIES_ID}/tmdb-id`, { tmdbId: 97727 });
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toEqual({ error: 'tmdb_id_conflict' });
    expect(store.state.get(SERIES_ID)?.tmdbId).toBeNull();
  });

  it('answers 404 series_not_found for unknown series', async () => {
    const url = await mount(createFakeStore());
    const res = await put(`${url}/tv/series/${SERIES_ID}/tmdb-id`, { tmdbId: 97727 });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'series_not_found' });
  });

  it('rejects malformed bodies with 400 invalid_request', async () => {
    const store = createFakeStore([{ id: SERIES_ID, tmdbId: null, monitored: true }]);
    const url = await mount(store);

    for (const body of [
      {},
      { tmdbId: 'x' },
      { tmdbId: 0 },
      { tmdbId: -5 },
      { tmdbId: 1.5 },
      // Above the integer column's bound.
      { tmdbId: 2_147_483_648 },
      // Non-boolean replace flag (#131).
      { tmdbId: 97727, replace: 'yes' },
    ]) {
      const res = await put(`${url}/tv/series/${SERIES_ID}/tmdb-id`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(store.state.get(SERIES_ID)?.tmdbId).toBeNull();
  });

  it('rejects a non-uuid series id with 400 invalid_request', async () => {
    const url = await mount(createFakeStore());
    const res = await put(`${url}/tv/series/not-a-uuid/tmdb-id`, { tmdbId: 97727 });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
  });

  it('replaces a wrong match when the body carries replace: true (#131)', async () => {
    const store = createFakeStore([{ id: SERIES_ID, tmdbId: 1396, monitored: true }]);
    const url = await mount(store);

    const res = await put(`${url}/tv/series/${SERIES_ID}/tmdb-id`, {
      tmdbId: 97727,
      replace: true,
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      seriesId: SERIES_ID,
      tmdbId: 97727,
      purged: 0,
      retained: 0,
    });
    expect(store.state.get(SERIES_ID)?.tmdbId).toBe(97727);
  });

  it('answers 409 tmdb_id_conflict for a replacement onto a held id (#131)', async () => {
    const store = createFakeStore([
      { id: OTHER_SERIES_ID, tmdbId: 97727, monitored: true },
      { id: SERIES_ID, tmdbId: 1396, monitored: true },
    ]);
    const url = await mount(store);

    const res = await put(`${url}/tv/series/${SERIES_ID}/tmdb-id`, {
      tmdbId: 97727,
      replace: true,
    });
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toEqual({ error: 'tmdb_id_conflict' });
    expect(store.state.get(SERIES_ID)?.tmdbId).toBe(1396);
  });
});