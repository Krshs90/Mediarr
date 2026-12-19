import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import type { TvGrabRequest } from '@mediarr/shared';
import { DownloadClientError } from '../download-clients/service.js';
import { GrabError, type GrabService } from './service.js';
import { tvGrabRoutes } from './routes.js';
import type { DownloadGrabRowWithClient } from './store.js';

/**
 * The TV grab routes (#29) against a fake service — the wire contract only:
 * request validation (the shared TV_GRAB_REQUEST / LIST_QUERY schemas), the
 * 201/200 status codes, the row→DTO boundary mapping (loose rows, the DTO
 * enforcing the static vocabularies), and the error mapping (GrabError and
 * DownloadClientError answer with their own static codes; anything else is
 * an internal fault). The auth chain (requireAuth + requireAdmin) is the
 * mount's concern and is covered in auth/middleware.test.ts.
 */

const SERIES_ID = '33333333-3333-4333-8333-333333333333';
const CLIENT_ID = '66666666-6666-4666-8666-666666666666';
const MAGNET =
  'magnet:?xt=urn:btih:ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12&tr=http://tracker.example/announce';

function grabRow(overrides: Partial<DownloadGrabRowWithClient> = {}): DownloadGrabRowWithClient {
  return {
    id: 'grab-1',
    moduleId: 'tv',
    seriesId: SERIES_ID,
    title: 'Abbott.Elementary.S01E02.1080p.WEB-DL.x264',
    downloadUrl: MAGNET,
    guid: 'guid-1',
    size: 1024,
    seeders: 5,
    category: 5040,
    clientId: CLIENT_ID,
    torrentId: 'torrent-1',
    status: 'sent',
    reason: null,
    rootFolderId: null,
    createdAt: new Date('2026-12-18T00:00:00Z'),
    clientName: 'Home Transmission',
    ...overrides,
  };
}

interface FakeServiceOptions {
  grabResult?: DownloadGrabRowWithClient;
  grabError?: Error;
  listResult?: DownloadGrabRowWithClient[];
  listError?: Error;
}

function createFakeService(options: FakeServiceOptions = {}): GrabService & {
  grabCalls: Array<{ request: TvGrabRequest; episodeIds?: string[] }>;
  listCalls: string[];
} {
  const grabCalls: Array<{ request: TvGrabRequest; episodeIds?: string[] }> = [];
  const listCalls: string[] = [];
  return {
    grabCalls,
    listCalls,
    async grab(request, grabOptions) {
      grabCalls.push({ request, episodeIds: grabOptions?.episodeIds });
      if (options.grabError) {
        throw options.grabError;
      }
      return options.grabResult ?? grabRow();
    },
    async listBySeries(seriesId) {
      listCalls.push(seriesId);
      if (options.listError) {
        throw options.listError;
      }
      return options.listResult ?? [];
    },
  };
}

const servers: Server[] = [];

async function mount(service: GrabService): Promise<string> {
  const app = express();
  app.use(express.json());
  // Mirrors the app.ts mount shape (minus the auth chain, which the
  // middleware tests own): the router owns the /tv/grabs paths.
  app.use('/tv/grabs', tvGrabRoutes({ service }));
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

function post(url: string, body: unknown) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('GET /tv/grabs', () => {
  it('returns the series history mapped through the DTO boundary', async () => {
    const service = createFakeService({ listResult: [grabRow()] });
    const base = await mount(service);
    const res = await fetch(`${base}/tv/grabs?seriesId=${SERIES_ID}`);
    expect(res.status).toBe(200);
    expect(service.listCalls).toEqual([SERIES_ID]);
    const body = (await res.json()) as { grabs: Array<Record<string, unknown>> };
    expect(body.grabs).toHaveLength(1);
    expect(body.grabs[0]).toMatchObject({
      id: 'grab-1',
      seriesId: SERIES_ID,
      title: 'Abbott.Elementary.S01E02.1080p.WEB-DL.x264',
      clientId: CLIENT_ID,
      clientName: 'Home Transmission',
      status: 'sent',
      reason: null,
      // The DTO boundary renders the row's Date as an ISO string.
      createdAt: '2026-12-18T00:00:00.000Z',
    });
  });

  it('rejects a missing or non-uuid seriesId with 400 invalid_request', async () => {
    const service = createFakeService();
    const base = await mount(service);
    for (const query of ['', '?seriesId=not-a-uuid', '?seriesId=']) {
      const res = await fetch(`${base}/tv/grabs${query}`);
      expect(res.status, query).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(service.listCalls).toHaveLength(0);
  });
});

describe('POST /tv/grabs', () => {
  it('grabs a release and answers 201 with the DTO', async () => {
    const service = createFakeService();
    const base = await mount(service);
    const res = await post(base + '/tv/grabs', {
      title: 'Abbott.Elementary.S01E02.1080p.WEB-DL.x264',
      downloadUrl: MAGNET,
      seriesId: SERIES_ID,
    });
    expect(res.status).toBe(201);
    expect(service.grabCalls).toHaveLength(1);
    expect(service.grabCalls[0]!.request).toMatchObject({
      title: 'Abbott.Elementary.S01E02.1080p.WEB-DL.x264',
      downloadUrl: MAGNET,
      seriesId: SERIES_ID,
    });
    // A manual grab carries no episode scope (the import attribution decides).
    expect(service.grabCalls[0]!.episodeIds).toBeUndefined();
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      id: 'grab-1',
      seriesId: SERIES_ID,
      clientName: 'Home Transmission',
      status: 'sent',
      createdAt: '2026-12-18T00:00:00.000Z',
    });
  });

  it('rejects malformed bodies with 400 invalid_request', async () => {
    const service = createFakeService();
    const base = await mount(service);
    const invalidBodies: unknown[] = [
      {},
      { title: 'Show', downloadUrl: MAGNET, seriesId: 'not-a-uuid' },
      { downloadUrl: MAGNET, seriesId: SERIES_ID },
      { title: 'Show', seriesId: SERIES_ID },
      { title: '', downloadUrl: MAGNET, seriesId: SERIES_ID },
    ];
    for (const body of invalidBodies) {
      const res = await post(base + '/tv/grabs', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(service.grabCalls).toHaveLength(0);
  });

  it('maps GrabError to its own status and static code', async () => {
    const base = await mount(createFakeService({ grabError: new GrabError(400, 'not_grabbable') }));
    const notGrabbable = await post(base + '/tv/grabs', {
      title: 'Show',
      downloadUrl: 'https://indexer.example/comments/1',
      seriesId: SERIES_ID,
    });
    expect(notGrabbable.status).toBe(400);
    await expect(notGrabbable.json()).resolves.toEqual({ error: 'not_grabbable' });

    const notFound = await mount(createFakeService({ grabError: new GrabError(404, 'not_found') }));
    const missing = await post(notFound + '/tv/grabs', {
      title: 'Show',
      downloadUrl: MAGNET,
      seriesId: SERIES_ID,
    });
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('maps DownloadClientError from the add-torrent step to its static code', async () => {
    const base = await mount(
      createFakeService({ grabError: new DownloadClientError(502, 'unreachable') }),
    );
    const res = await post(base + '/tv/grabs', {
      title: 'Show',
      downloadUrl: MAGNET,
      seriesId: SERIES_ID,
    });
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toEqual({ error: 'unreachable' });
  });

  it('answers 500 internal_error for anything unexpected', async () => {
    const base = await mount(createFakeService({ grabError: new Error('boom') }));
    const res = await post(base + '/tv/grabs', {
      title: 'Show',
      downloadUrl: MAGNET,
      seriesId: SERIES_ID,
    });
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: 'internal_error' });
  });
});