import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ModuleContext } from '@mediarr/module-api';
import type { MovieMetadataProvider } from './metadata/types.js';
import { MovieMetadataError } from './metadata/types.js';
import type {
  MovieCollectionRowWithMovies,
  MovieLibraryRow,
  MovieLibraryStore,
  MovieQualityProfileRow,
} from './library/store.js';
import { createMoviesModule } from './index.js';

// The metadata routes don't touch the module context; a stub satisfies the
// MediarrModule contract for mounting.
const stubCtx = {
  db: undefined as never,
  logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  enqueueJob: async () => '',
} as ModuleContext;

function fakeProvider(overrides: Partial<MovieMetadataProvider> = {}): MovieMetadataProvider {
  return {
    searchMovies: vi.fn().mockResolvedValue([]),
    getMovie: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

const MATRIX = {
  tmdbId: 603,
  title: 'The Matrix',
  overview: 'A hacker discovers reality.',
  posterUrl: null,
  backdropUrl: null,
  releaseDate: '1999-03-31',
  runtimeMinutes: 136,
  genres: ['Action', 'Science Fiction'],
  collection: null,
};

let baseUrl: string;
const servers: Server[] = [];

async function mount(router: Router): Promise<string> {
  const app = express();
  // The server mounts the module router as-is (under /api/v1/modules/movies),
  // so routes keep their own /metadata prefix here too.
  app.use(router);
  // Mirrors apps/server/src/app.ts: unhandled errors become a static 500.
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

beforeAll(async () => {
  baseUrl = await mount(createMoviesModule().createRouter(stubCtx));
});

afterAll(async () => {
  await Promise.all(
    servers.map(
      (server) => new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
});

describe('movies metadata routes', () => {
  it('answers 503 provider_not_configured without an API key', async () => {
    const search = await fetch(`${baseUrl}/metadata/search?q=anything`);
    expect(search.status).toBe(503);
    await expect(search.json()).resolves.toEqual({ error: 'provider_not_configured' });

    const detail = await fetch(`${baseUrl}/metadata/movie/603`);
    expect(detail.status).toBe(503);
    await expect(detail.json()).resolves.toEqual({ error: 'provider_not_configured' });
  });
});

describe('movies metadata routes with a provider', () => {
  it('passes a validated query to searchMovies and returns its hits', async () => {
    const provider = fakeProvider({
      searchMovies: vi.fn().mockResolvedValue([
        {
          tmdbId: 603,
          title: 'The Matrix',
          overview: null,
          posterUrl: null,
          releaseDate: '1999-03-31',
        },
      ]),
    });
    const url = await mount(createMoviesModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/search?q=%20the%20matrix%20`);
    expect(res.status).toBe(200);
    expect(provider.searchMovies).toHaveBeenCalledWith('the matrix');
    await expect(res.json()).resolves.toEqual([
      {
        tmdbId: 603,
        title: 'The Matrix',
        overview: null,
        posterUrl: null,
        releaseDate: '1999-03-31',
      },
    ]);
  });

  it('rejects missing, empty and oversized queries with 400 invalid_query', async () => {
    const provider = fakeProvider();
    const url = await mount(createMoviesModule({ metadataProvider: provider }).createRouter(stubCtx));

    for (const q of ['', '   ', `x`.repeat(101)]) {
      const suffix = q === '' ? '' : `?q=${encodeURIComponent(q)}`;
      const res = await fetch(`${url}/metadata/search${suffix}`);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_query' });
    }
    expect(provider.searchMovies).not.toHaveBeenCalled();
  });

  it('returns the movie details for a validated id', async () => {
    const provider = fakeProvider({ getMovie: vi.fn().mockResolvedValue(MATRIX) });
    const url = await mount(createMoviesModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/movie/603`);
    expect(res.status).toBe(200);
    expect(provider.getMovie).toHaveBeenCalledWith(603);
    await expect(res.json()).resolves.toEqual(MATRIX);
  });

  it('maps a missing movie to 404 not_found', async () => {
    const provider = fakeProvider({ getMovie: vi.fn().mockResolvedValue(null) });
    const url = await mount(createMoviesModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/movie/4245`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects non-numeric and oversized movie ids with 400', async () => {
    const provider = fakeProvider();
    const url = await mount(createMoviesModule({ metadataProvider: provider }).createRouter(stubCtx));

    for (const id of ['abc', '-1', '0', '2147483648']) {
      const res = await fetch(`${url}/metadata/movie/${id}`);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_movie_id' });
    }
    expect(provider.getMovie).not.toHaveBeenCalled();
  });

  it('maps provider reason codes to their HTTP statuses', async () => {
    const cases: Array<[MovieMetadataError, number]> = [
      [new MovieMetadataError('rate_limited'), 429],
      [new MovieMetadataError('unauthorized'), 502],
      [new MovieMetadataError('timeout'), 502],
      [new MovieMetadataError('invalid_response'), 502],
    ];
    for (const [error, status] of cases) {
      const provider = fakeProvider({ searchMovies: vi.fn().mockRejectedValue(error) });
      const url = await mount(createMoviesModule({ metadataProvider: provider }).createRouter(stubCtx));

      const res = await fetch(`${url}/metadata/search?q=x`);
      expect(res.status).toBe(status);
      await expect(res.json()).resolves.toEqual({ error: error.reason });
    }
  });

  it('lets unknown errors fall through to the server error handler', async () => {
    const provider = fakeProvider({
      searchMovies: vi.fn().mockRejectedValue(new Error('boom')),
    });
    const url = await mount(createMoviesModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/search?q=x`);
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: 'internal_error' });
  });
});

function movieRow(overrides: Partial<MovieLibraryRow> = {}): MovieLibraryRow {
  return {
    id: 'movie-1',
    tmdbId: 603,
    title: 'The Matrix',
    sortTitle: null,
    overview: 'A hacker discovers reality.',
    posterUrl: null,
    year: 1999,
    monitored: true,
    path: null,
    qualityProfileId: null,
    mediaItemId: null,
    filePath: null,
    quality: null,
    createdAt: new Date('2026-12-13T00:00:00.000Z'),
    ...overrides,
  };
}

function fakeLibrary(overrides: Partial<MovieLibraryStore> = {}): MovieLibraryStore {
  return {
    listMissingMovies: vi.fn().mockResolvedValue([]),
    listMoviesWithFile: vi.fn().mockResolvedValue([]),
    listQualityProfiles: vi.fn().mockResolvedValue([]),
    listCollections: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

describe('movies library views (issue #36)', () => {
  it('GET /missing returns the DTO-validated missing list', async () => {
    const library = fakeLibrary({
      listMissingMovies: vi.fn().mockResolvedValue([movieRow()]),
    });
    const url = await mount(createMoviesModule({ libraryStore: library }).createRouter(stubCtx));

    const res = await fetch(`${url}/missing`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      movies: [
        {
          id: 'movie-1',
          tmdbId: 603,
          title: 'The Matrix',
          sortTitle: null,
          overview: 'A hacker discovers reality.',
          posterUrl: null,
          year: 1999,
          monitored: true,
          path: null,
          qualityProfileId: null,
          mediaItemId: null,
          filePath: null,
          quality: null,
          createdAt: '2026-12-13T00:00:00.000Z',
        },
      ],
    });
  });

  it('GET /missing answers an empty list when nothing is missing', async () => {
    const library = fakeLibrary();
    const url = await mount(createMoviesModule({ libraryStore: library }).createRouter(stubCtx));

    const res = await fetch(`${url}/missing`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ movies: [] });
  });

  it('GET /missing propagates store failures to the error handler', async () => {
    const library = fakeLibrary({
      listMissingMovies: vi.fn().mockRejectedValue(new Error('db down')),
    });
    const url = await mount(createMoviesModule({ libraryStore: library }).createRouter(stubCtx));

    const res = await fetch(`${url}/missing`);
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: 'internal_error' });
  });

  it('GET /collections returns collections with their members grouped', async () => {
    const collection: MovieCollectionRowWithMovies = {
      id: 'col-1',
      tmdbId: 2344,
      name: 'Matrix Collection',
      monitored: true,
      movies: [
        {
          id: 'movie-2',
          tmdbId: 603,
          title: 'The Matrix',
          year: 1999,
          posterUrl: 'https://image.example/p.jpg',
          monitored: true,
          filePath: '/movies/the.matrix.mkv',
        },
      ],
    };
    const library = fakeLibrary({
      listCollections: vi.fn().mockResolvedValue([collection]),
    });
    const url = await mount(createMoviesModule({ libraryStore: library }).createRouter(stubCtx));

    const res = await fetch(`${url}/collections`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      collections: [
        {
          id: 'col-1',
          tmdbId: 2344,
          name: 'Matrix Collection',
          monitored: true,
          movies: [
            {
              id: 'movie-2',
              tmdbId: 603,
              title: 'The Matrix',
              year: 1999,
              posterUrl: 'https://image.example/p.jpg',
              monitored: true,
              filePath: '/movies/the.matrix.mkv',
            },
          ],
        },
      ],
    });
  });

  it('GET /collections answers an empty list before any refresh has run', async () => {
    const library = fakeLibrary();
    const url = await mount(createMoviesModule({ libraryStore: library }).createRouter(stubCtx));

    const res = await fetch(`${url}/collections`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ collections: [] });
  });
});

describe('movies wanted view (issue #37)', () => {
  const DEFAULT_PROFILE: MovieQualityProfileRow = {
    id: 'qp-1',
    name: 'Any',
    isDefault: true,
    qualities: [{ resolution: '1080p', source: 'web' }],
    upgradeAllowed: true,
  };

  // res.json() is unknown; the wanted tests inspect the payload shape.
  interface WantedBody {
    missing: Array<{ id: string }>;
    upgradeCandidates: Array<{ id: string; quality?: unknown; qualityProfileId?: unknown }>;
  }

  it('GET /wanted returns missing movies and cutoff-unverified candidates', async () => {
    const library = fakeLibrary({
      listMissingMovies: vi.fn().mockResolvedValue([movieRow()]),
      listMoviesWithFile: vi.fn().mockResolvedValue([
        movieRow({
          id: 'movie-2',
          title: 'The Matrix Reloaded',
          tmdbId: 604,
          filePath: '/movies/the.matrix.reloadied.2003.720p.WEB-DL.mkv',
          quality: { resolution: '720p', source: 'web', gradedFrom: 'filename' },
        }),
      ]),
      listQualityProfiles: vi.fn().mockResolvedValue([DEFAULT_PROFILE]),
    });
    const url = await mount(createMoviesModule({ libraryStore: library }).createRouter(stubCtx));

    const res = await fetch(`${url}/wanted`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as WantedBody;
    expect(body.missing).toHaveLength(1);
    expect(body.missing[0]?.id).toBe('movie-1');
    // 720p web is below the 1080p web cutoff → an upgrade candidate.
    expect(body.upgradeCandidates).toHaveLength(1);
    expect(body.upgradeCandidates[0]).toMatchObject({
      id: 'movie-2',
      quality: { resolution: '720p', source: 'web', gradedFrom: 'filename' },
      qualityProfileId: null,
    });
  });

  it('GET /wanted excludes at-cutoff, disallowed and ungraded movies', async () => {
    const library = fakeLibrary({
      listMoviesWithFile: vi.fn().mockResolvedValue([
        // At the cutoff: not an upgrade.
        movieRow({
          id: 'movie-1',
          filePath: '/movies/a.1080p.WEB-DL.mkv',
          quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
        }),
        // Ungraded: never guessed into a candidate.
        movieRow({ id: 'movie-2', filePath: '/movies/b.mkv', quality: null }),
        // Corrupt stored grade: parses as ungraded, not a candidate.
        movieRow({ id: 'movie-3', filePath: '/movies/c.mkv', quality: { bogus: true } }),
      ]),
      listQualityProfiles: vi.fn().mockResolvedValue([DEFAULT_PROFILE]),
    });
    const url = await mount(createMoviesModule({ libraryStore: library }).createRouter(stubCtx));

    const res = await fetch(`${url}/wanted`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ missing: [], upgradeCandidates: [] });
  });

  it('GET /wanted respects upgradeAllowed and assigned profiles', async () => {
    const noUpgrades: MovieQualityProfileRow = { ...DEFAULT_PROFILE, upgradeAllowed: false };
    const assigned: MovieQualityProfileRow = {
      ...DEFAULT_PROFILE,
      id: 'qp-2',
      isDefault: false,
      qualities: [{ resolution: '2160p', source: 'bluray' }],
    };
    const library = fakeLibrary({
      listMoviesWithFile: vi.fn().mockResolvedValue([
        movieRow({
          id: 'movie-1',
          filePath: '/movies/a.720p.WEB-DL.mkv',
          quality: { resolution: '720p', source: 'web', gradedFrom: 'filename' },
        }),
        movieRow({
          id: 'movie-2',
          qualityProfileId: 'qp-2',
          filePath: '/movies/b.1080p.WEB-DL.mkv',
          quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' },
        }),
      ]),
      listQualityProfiles: vi.fn().mockResolvedValue([noUpgrades, assigned]),
    });
    const url = await mount(createMoviesModule({ libraryStore: library }).createRouter(stubCtx));

    const res = await fetch(`${url}/wanted`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as WantedBody;
    // movie-1: the default profile disallows upgrades → not a candidate.
    // movie-2: the assigned profile's cutoff is 2160p bluray, and 1080p web
    // ranks below it → a candidate even though 1080p web isn't allowed.
    expect(body.upgradeCandidates).toHaveLength(1);
    expect(body.upgradeCandidates[0]?.id).toBe('movie-2');
  });

  it('GET /wanted answers empty lists when nothing is wanted', async () => {
    const library = fakeLibrary();
    const url = await mount(createMoviesModule({ libraryStore: library }).createRouter(stubCtx));

    const res = await fetch(`${url}/wanted`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ missing: [], upgradeCandidates: [] });
  });

  it('GET /wanted propagates store failures to the error handler', async () => {
    const library = fakeLibrary({
      listMoviesWithFile: vi.fn().mockRejectedValue(new Error('db down')),
    });
    const url = await mount(createMoviesModule({ libraryStore: library }).createRouter(stubCtx));

    const res = await fetch(`${url}/wanted`);
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: 'internal_error' });
  });
});