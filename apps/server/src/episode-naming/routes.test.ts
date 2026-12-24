import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { EPISODE_NAMING_DEFAULT_FORMAT } from '@mediarr/shared';
import { createEpisodeNamingService } from './service.js';
import { episodeNamingRoutes } from './routes.js';
import type { EpisodeNamingPreviewRow, EpisodeNamingStore } from './store.js';

const servers: Server[] = [];

/** In-memory store stand-in; the routes are exercised through the real service. */
function createFakeStore(previewRow: EpisodeNamingPreviewRow | null = null): EpisodeNamingStore {
  let format: string | null = null;
  return {
    async getFormat() {
      return format;
    },
    async setFormat(value) {
      format = value;
    },
    async getEpisodePreviewRow() {
      return previewRow;
    },
  };
}

async function mount(previewRow: EpisodeNamingPreviewRow | null = null): Promise<{
  url: string;
  episodeId: string;
}> {
  const service = createEpisodeNamingService({ store: createFakeStore(previewRow) });
  const app = express();
  app.use(express.json());
  app.use('/tv/naming', episodeNamingRoutes({ service }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    // Mirrors the server's error handler: static code only.
    expect(error.message).toBeTruthy();
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  // Real UUIDs: preview requests are validated against z.uuid().
  return { url: `http://127.0.0.1:${port}`, episodeId: randomUUID() };
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

function pilotRow(episodeId: string, overrides: Partial<EpisodeNamingPreviewRow> = {}): EpisodeNamingPreviewRow {
  return {
    episodeId,
    seriesTitle: 'Breaking Bad',
    seasonNumber: 1,
    episodeNumber: '2',
    title: 'Pilot',
    seriesPath: '/data/media/tv/Breaking Bad (2008)',
    ...overrides,
  };
}

describe('GET /tv/naming', () => {
  it('answers with the default format until one is stored', async () => {
    const { url } = await mount();
    const res = await fetch(`${url}/tv/naming`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ format: EPISODE_NAMING_DEFAULT_FORMAT });
  });
});

describe('PUT /tv/naming', () => {
  it('stores a valid format and echoes it', async () => {
    const { url } = await mount();
    const res = await fetch(`${url}/tv/naming`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: '{series} S{season:00}E{episode:00}' }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ format: '{series} S{season:00}E{episode:00}' });

    const after = await fetch(`${url}/tv/naming`);
    await expect(after.json()).resolves.toEqual({ format: '{series} S{season:00}E{episode:00}' });
  });

  it('rejects a missing format with 400 invalid_request', async () => {
    const { url } = await mount();
    const res = await fetch(`${url}/tv/naming`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
  });

  it('rejects unknown placeholders with 400 invalid_format and the tokens', async () => {
    const { url } = await mount();
    const res = await fetch(`${url}/tv/naming`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: '{series} - {seasn}' }),
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: 'invalid_format',
      reason: 'unknown_placeholder',
      unknown: ['{seasn}'],
    });
  });
});

describe('POST /tv/naming/preview', () => {
  it('renders the filename and path for a tracked episode', async () => {
    const { url, episodeId } = await mount(pilotRow('unused'));
    const res = await fetch(`${url}/tv/naming/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ episodeId }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { episodeId: string; fileName: string; path: string | null };
    expect(body.episodeId).toBe(episodeId);
    expect(body.fileName).toBe('Breaking Bad - S01E02 - Pilot');
    expect(body.path).toBe('/data/media/tv/Breaking Bad (2008)/Breaking Bad - S01E02 - Pilot');
  });

  it('previews an unassigned series as the bare filename', async () => {
    // The row carries its own id; the request id only needs to be a valid uuid.
    const { url, episodeId } = await mount(pilotRow(randomUUID(), { seriesPath: null }));
    const res = await fetch(`${url}/tv/naming/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ episodeId }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { fileName: string; path: string | null };
    expect(body.fileName).toBe('Breaking Bad - S01E02 - Pilot');
    expect(body.path).toBeNull();
  });

  it('rejects a non-uuid episodeId with 400 invalid_request', async () => {
    const { url } = await mount();
    const res = await fetch(`${url}/tv/naming/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ episodeId: 'not-a-uuid' }),
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
  });

  it('404s on an unknown episode', async () => {
    const { url, episodeId } = await mount();
    const res = await fetch(`${url}/tv/naming/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ episodeId }),
    });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'episode_not_found' });
  });

  it('previews a format override live without storing it (issue #112)', async () => {
    const { url, episodeId } = await mount(pilotRow('unused'));
    const res = await fetch(`${url}/tv/naming/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ episodeId, format: '{series} S{season:00}E{episode:00}' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { fileName: string };
    expect(body.fileName).toBe('Breaking Bad S01E02');

    // The override never touched the stored format.
    const stored = await fetch(`${url}/tv/naming`);
    await expect(stored.json()).resolves.toEqual({ format: EPISODE_NAMING_DEFAULT_FORMAT });
  });

  it('rejects an invalid format override with 400 invalid_format and the tokens', async () => {
    const { url, episodeId } = await mount(pilotRow('unused'));
    const res = await fetch(`${url}/tv/naming/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ episodeId, format: '{series} - {seasn}' }),
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: 'invalid_format',
      reason: 'unknown_placeholder',
      unknown: ['{seasn}'],
    });
  });
});