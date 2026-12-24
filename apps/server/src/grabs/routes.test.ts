import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import type {
  BookGrabRequest,
  MovieGrabRequest,
  MusicGrabRequest,
  TvGrabRequest,
} from '@mediarr/shared';
import { DownloadClientError } from '../download-clients/service.js';
import { GrabError, type GrabService } from './service.js';
import { bookGrabRoutes, movieGrabRoutes, musicGrabRoutes, tvGrabRoutes } from './routes.js';
import type { DownloadGrabRowWithClient } from './store.js';

/**
 * The grab routes (#29 TV, #145 movies, #161 music, #176 books) against a
 * fake service — the wire contract only: request validation (the shared GRAB_REQUEST /
 * LIST_QUERY schemas), the 201/200 status codes, the row→DTO boundary
 * mapping (loose rows, the DTO enforcing the static vocabularies), and the
 * error mapping (GrabError and DownloadClientError answer with their own
 * static codes; anything else is an internal fault). The auth chain
 * (requireAuth + requireAdmin) is the mount's concern and is covered in
 * auth/middleware.test.ts.
 */

const SERIES_ID = '33333333-3333-4333-8333-333333333333';
const MOVIE_ID = '44444444-4444-4444-8444-444444444444';
const CLIENT_ID = '66666666-6666-4666-8666-666666666666';
const ALBUM_ID = '77777777-7777-4777-8777-777777777777';
const BOOK_ID = '88888888-8888-4888-8888-888888888888';
const MAGNET =
  'magnet:?xt=urn:btih:ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12&tr=http://tracker.example/announce';

function grabRow(overrides: Partial<DownloadGrabRowWithClient> = {}): DownloadGrabRowWithClient {
  return {
    id: 'grab-1',
    moduleId: 'tv',
    seriesId: SERIES_ID,
    movieId: null,
    albumId: null,
    bookId: null,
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

function movieGrabRow(
  overrides: Partial<DownloadGrabRowWithClient> = {},
): DownloadGrabRowWithClient {
  return {
    ...grabRow(),
    moduleId: 'movies',
    seriesId: null,
    movieId: MOVIE_ID,
    title: "Ocean's.Eleven.2001.1080p.BluRay.x264",
    size: 8192,
    seeders: 3,
    category: 2070,
    ...overrides,
  };
}

function musicGrabRow(
  overrides: Partial<DownloadGrabRowWithClient> = {},
): DownloadGrabRowWithClient {
  return {
    ...grabRow(),
    moduleId: 'music',
    seriesId: null,
    movieId: null,
    albumId: ALBUM_ID,
    title: 'Radiohead - Ok Computer (1997) [FLAC]',
    size: 307200,
    seeders: 7,
    category: 3010,
    ...overrides,
  };
}

function bookGrabRow(
  overrides: Partial<DownloadGrabRowWithClient> = {},
): DownloadGrabRowWithClient {
  return {
    ...grabRow(),
    moduleId: 'books',
    seriesId: null,
    movieId: null,
    albumId: null,
    bookId: BOOK_ID,
    title: 'Andy Weir - The Martian (2011) [EPUB]',
    size: 2048,
    seeders: 4,
    category: 7020,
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
  grabCalls: Array<{
    request: TvGrabRequest | MovieGrabRequest | MusicGrabRequest | BookGrabRequest;
    episodeIds?: string[];
  }>;
  listCalls: string[];
  listMovieCalls: string[];
  listAlbumCalls: string[];
  listBookCalls: string[];
} {
  const grabCalls: Array<{
    request: TvGrabRequest | MovieGrabRequest | MusicGrabRequest | BookGrabRequest;
    episodeIds?: string[];
  }> = [];
  const listCalls: string[] = [];
  const listMovieCalls: string[] = [];
  const listAlbumCalls: string[] = [];
  const listBookCalls: string[] = [];
  return {
    grabCalls,
    listCalls,
    listMovieCalls,
    listAlbumCalls,
    listBookCalls,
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
    async listByMovie(movieId) {
      listMovieCalls.push(movieId);
      if (options.listError) {
        throw options.listError;
      }
      return options.listResult ?? [];
    },
    async listByAlbum(albumId) {
      listAlbumCalls.push(albumId);
      if (options.listError) {
        throw options.listError;
      }
      return options.listResult ?? [];
    },
    async listByBook(bookId) {
      listBookCalls.push(bookId);
      if (options.listError) {
        throw options.listError;
      }
      return options.listResult ?? [];
    },
  };
}

const servers: Server[] = [];

async function mountRouter(mountPath: string, router: Router): Promise<string> {
  const app = express();
  app.use(express.json());
  // Mirrors the app.ts mount shape (minus the auth chain, which the
  // middleware tests own): the router owns its module's /grabs paths.
  app.use(mountPath, router);
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

async function mount(service: GrabService): Promise<string> {
  return mountRouter('/tv/grabs', tvGrabRoutes({ service }));
}

async function mountMovie(service: GrabService): Promise<string> {
  return mountRouter('/movies/grabs', movieGrabRoutes({ service }));
}

async function mountMusic(service: GrabService): Promise<string> {
  return mountRouter('/music/grabs', musicGrabRoutes({ service }));
}

async function mountBook(service: GrabService): Promise<string> {
  return mountRouter('/books/grabs', bookGrabRoutes({ service }));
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

describe('GET /movies/grabs (#145)', () => {
  it('returns the movie history mapped through the DTO boundary', async () => {
    const service = createFakeService({ listResult: [movieGrabRow()] });
    const base = await mountMovie(service);
    const res = await fetch(`${base}/movies/grabs?movieId=${MOVIE_ID}`);
    expect(res.status).toBe(200);
    expect(service.listMovieCalls).toEqual([MOVIE_ID]);
    const body = (await res.json()) as { grabs: Array<Record<string, unknown>> };
    expect(body.grabs).toHaveLength(1);
    expect(body.grabs[0]).toMatchObject({
      id: 'grab-1',
      movieId: MOVIE_ID,
      title: "Ocean's.Eleven.2001.1080p.BluRay.x264",
      clientId: CLIENT_ID,
      clientName: 'Home Transmission',
      status: 'sent',
      reason: null,
      createdAt: '2026-12-18T00:00:00.000Z',
    });
    // The TV scope id never rides the movie DTO — the mappers are separate.
    expect(body.grabs[0]).not.toHaveProperty('seriesId');
  });

  it('rejects a missing or non-uuid movieId with 400 invalid_request', async () => {
    const service = createFakeService();
    const base = await mountMovie(service);
    for (const query of ['', '?movieId=not-a-uuid', '?movieId=', `?seriesId=${SERIES_ID}`]) {
      const res = await fetch(`${base}/movies/grabs${query}`);
      expect(res.status, query).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(service.listMovieCalls).toHaveLength(0);
  });
});

describe('POST /movies/grabs (#145)', () => {
  it('grabs a release and answers 201 with the movie DTO', async () => {
    const service = createFakeService({ grabResult: movieGrabRow() });
    const base = await mountMovie(service);
    const res = await post(base + '/movies/grabs', {
      title: "Ocean's.Eleven.2001.1080p.BluRay.x264",
      downloadUrl: MAGNET,
      movieId: MOVIE_ID,
    });
    expect(res.status).toBe(201);
    expect(service.grabCalls).toHaveLength(1);
    expect(service.grabCalls[0]!.request).toMatchObject({
      title: "Ocean's.Eleven.2001.1080p.BluRay.x264",
      downloadUrl: MAGNET,
      movieId: MOVIE_ID,
    });
    // A movie grab carries no episode scope — the scope rides the row itself.
    expect(service.grabCalls[0]!.episodeIds).toBeUndefined();
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      id: 'grab-1',
      movieId: MOVIE_ID,
      clientName: 'Home Transmission',
      status: 'sent',
      createdAt: '2026-12-18T00:00:00.000Z',
    });
    expect(body).not.toHaveProperty('seriesId');
  });

  it('rejects TV-shaped or malformed bodies with 400 invalid_request', async () => {
    const service = createFakeService();
    const base = await mountMovie(service);
    const invalidBodies: unknown[] = [
      {},
      // The TV scope id is not the movie scope id — the module-explicit
      // wire shapes never mix.
      { title: 'Movie', downloadUrl: MAGNET, seriesId: SERIES_ID },
      { title: 'Movie', downloadUrl: MAGNET, movieId: 'not-a-uuid' },
      { downloadUrl: MAGNET, movieId: MOVIE_ID },
      { title: 'Movie', movieId: MOVIE_ID },
      { title: '', downloadUrl: MAGNET, movieId: MOVIE_ID },
    ];
    for (const body of invalidBodies) {
      const res = await post(base + '/movies/grabs', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(service.grabCalls).toHaveLength(0);
  });

  it('maps GrabError to its own status and static code', async () => {
    const base = await mountMovie(
      createFakeService({ grabError: new GrabError(404, 'not_found') }),
    );
    const res = await post(base + '/movies/grabs', {
      title: 'Movie',
      downloadUrl: MAGNET,
      movieId: MOVIE_ID,
    });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });
});

describe('GET /music/grabs (#161)', () => {
  it('returns the album history mapped through the DTO boundary', async () => {
    const service = createFakeService({ listResult: [musicGrabRow()] });
    const base = await mountMusic(service);
    const res = await fetch(`${base}/music/grabs?albumId=${ALBUM_ID}`);
    expect(res.status).toBe(200);
    expect(service.listAlbumCalls).toEqual([ALBUM_ID]);
    const body = (await res.json()) as { grabs: Array<Record<string, unknown>> };
    expect(body.grabs).toHaveLength(1);
    expect(body.grabs[0]).toMatchObject({
      id: 'grab-1',
      albumId: ALBUM_ID,
      title: 'Radiohead - Ok Computer (1997) [FLAC]',
      clientId: CLIENT_ID,
      clientName: 'Home Transmission',
      status: 'sent',
      reason: null,
      createdAt: '2026-12-18T00:00:00.000Z',
    });
    // The TV and movie scope ids never ride the music DTO — the mappers
    // are separate.
    expect(body.grabs[0]).not.toHaveProperty('seriesId');
    expect(body.grabs[0]).not.toHaveProperty('movieId');
  });

  it('rejects a missing or non-uuid albumId with 400 invalid_request', async () => {
    const service = createFakeService();
    const base = await mountMusic(service);
    for (const query of ['', '?albumId=not-a-uuid', '?albumId=', `?seriesId=${SERIES_ID}`]) {
      const res = await fetch(`${base}/music/grabs${query}`);
      expect(res.status, query).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(service.listAlbumCalls).toHaveLength(0);
  });
});

describe('POST /music/grabs (#161)', () => {
  it('grabs a release and answers 201 with the music DTO', async () => {
    const service = createFakeService({ grabResult: musicGrabRow() });
    const base = await mountMusic(service);
    const res = await post(base + '/music/grabs', {
      title: 'Radiohead - Ok Computer (1997) [FLAC]',
      downloadUrl: MAGNET,
      albumId: ALBUM_ID,
    });
    expect(res.status).toBe(201);
    expect(service.grabCalls).toHaveLength(1);
    expect(service.grabCalls[0]!.request).toMatchObject({
      title: 'Radiohead - Ok Computer (1997) [FLAC]',
      downloadUrl: MAGNET,
      albumId: ALBUM_ID,
    });
    // An album grab carries no episode scope — the scope rides the row
    // itself.
    expect(service.grabCalls[0]!.episodeIds).toBeUndefined();
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      id: 'grab-1',
      albumId: ALBUM_ID,
      clientName: 'Home Transmission',
      status: 'sent',
      createdAt: '2026-12-18T00:00:00.000Z',
    });
    expect(body).not.toHaveProperty('seriesId');
    expect(body).not.toHaveProperty('movieId');
  });

  it('rejects TV- or movie-shaped or malformed bodies with 400 invalid_request', async () => {
    const service = createFakeService();
    const base = await mountMusic(service);
    const invalidBodies: unknown[] = [
      {},
      // The TV and movie scope ids are not the album scope id — the
      // module-explicit wire shapes never mix.
      { title: 'Album', downloadUrl: MAGNET, seriesId: SERIES_ID },
      { title: 'Album', downloadUrl: MAGNET, movieId: MOVIE_ID },
      { title: 'Album', downloadUrl: MAGNET, albumId: 'not-a-uuid' },
      { downloadUrl: MAGNET, albumId: ALBUM_ID },
      { title: 'Album', albumId: ALBUM_ID },
      { title: '', downloadUrl: MAGNET, albumId: ALBUM_ID },
    ];
    for (const body of invalidBodies) {
      const res = await post(base + '/music/grabs', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(service.grabCalls).toHaveLength(0);
  });

  it('maps GrabError to its own status and static code', async () => {
    const base = await mountMusic(
      createFakeService({ grabError: new GrabError(404, 'not_found') }),
    );
    const res = await post(base + '/music/grabs', {
      title: 'Album',
      downloadUrl: MAGNET,
      albumId: ALBUM_ID,
    });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });
});

describe('GET /books/grabs (#176)', () => {
  it('returns the book history mapped through the DTO boundary', async () => {
    const service = createFakeService({ listResult: [bookGrabRow()] });
    const base = await mountBook(service);
    const res = await fetch(`${base}/books/grabs?bookId=${BOOK_ID}`);
    expect(res.status).toBe(200);
    expect(service.listBookCalls).toEqual([BOOK_ID]);
    const body = (await res.json()) as { grabs: Array<Record<string, unknown>> };
    expect(body.grabs).toHaveLength(1);
    expect(body.grabs[0]).toMatchObject({
      id: 'grab-1',
      bookId: BOOK_ID,
      title: 'Andy Weir - The Martian (2011) [EPUB]',
      clientId: CLIENT_ID,
      clientName: 'Home Transmission',
      status: 'sent',
      reason: null,
      createdAt: '2026-12-18T00:00:00.000Z',
    });
    // The TV, movie and album scope ids never ride the book DTO — the
    // mappers are separate.
    expect(body.grabs[0]).not.toHaveProperty('seriesId');
    expect(body.grabs[0]).not.toHaveProperty('movieId');
    expect(body.grabs[0]).not.toHaveProperty('albumId');
  });

  it('rejects a missing or non-uuid bookId with 400 invalid_request', async () => {
    const service = createFakeService();
    const base = await mountBook(service);
    for (const query of ['', '?bookId=not-a-uuid', '?bookId=', `?seriesId=${SERIES_ID}`]) {
      const res = await fetch(`${base}/books/grabs${query}`);
      expect(res.status, query).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(service.listBookCalls).toHaveLength(0);
  });
});

describe('POST /books/grabs (#176)', () => {
  it('grabs a release and answers 201 with the book DTO', async () => {
    const service = createFakeService({ grabResult: bookGrabRow() });
    const base = await mountBook(service);
    const res = await post(base + '/books/grabs', {
      title: 'Andy Weir - The Martian (2011) [EPUB]',
      downloadUrl: MAGNET,
      bookId: BOOK_ID,
    });
    expect(res.status).toBe(201);
    expect(service.grabCalls).toHaveLength(1);
    expect(service.grabCalls[0]!.request).toMatchObject({
      title: 'Andy Weir - The Martian (2011) [EPUB]',
      downloadUrl: MAGNET,
      bookId: BOOK_ID,
    });
    // A book grab carries no episode scope — the scope rides the row
    // itself.
    expect(service.grabCalls[0]!.episodeIds).toBeUndefined();
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      id: 'grab-1',
      bookId: BOOK_ID,
      clientName: 'Home Transmission',
      status: 'sent',
      createdAt: '2026-12-18T00:00:00.000Z',
    });
    expect(body).not.toHaveProperty('seriesId');
    expect(body).not.toHaveProperty('movieId');
    expect(body).not.toHaveProperty('albumId');
  });

  it('rejects TV-, movie- or album-shaped or malformed bodies with 400 invalid_request', async () => {
    const service = createFakeService();
    const base = await mountBook(service);
    const invalidBodies: unknown[] = [
      {},
      // The TV, movie and album scope ids are not the book scope id — the
      // module-explicit wire shapes never mix.
      { title: 'Book', downloadUrl: MAGNET, seriesId: SERIES_ID },
      { title: 'Book', downloadUrl: MAGNET, movieId: MOVIE_ID },
      { title: 'Book', downloadUrl: MAGNET, albumId: ALBUM_ID },
      { title: 'Book', downloadUrl: MAGNET, bookId: 'not-a-uuid' },
      { downloadUrl: MAGNET, bookId: BOOK_ID },
      { title: 'Book', bookId: BOOK_ID },
      { title: '', downloadUrl: MAGNET, bookId: BOOK_ID },
    ];
    for (const body of invalidBodies) {
      const res = await post(base + '/books/grabs', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(service.grabCalls).toHaveLength(0);
  });

  it('maps GrabError to its own status and static code', async () => {
    const base = await mountBook(
      createFakeService({ grabError: new GrabError(404, 'not_found') }),
    );
    const res = await post(base + '/books/grabs', {
      title: 'Book',
      downloadUrl: MAGNET,
      bookId: BOOK_ID,
    });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });
});