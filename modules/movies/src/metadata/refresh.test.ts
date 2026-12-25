import { describe, expect, it, vi } from 'vitest';
import type { MovieMetadata } from '@mediarr/shared';
import { runMovieMetadataRefresh, toReleaseYear } from './refresh.js';
import { MovieMetadataError, type MovieMetadataProvider } from './types.js';
import type { MovieMetadataValues, MovieRefreshRow, MovieRefreshStore } from './refresh-store.js';

function meta(overrides: Partial<MovieMetadata> = {}): MovieMetadata {
  return {
    tmdbId: 603,
    title: 'The Matrix',
    overview: 'A hacker discovers reality is a simulation.',
    posterUrl: 'https://image.example/poster.jpg',
    backdropUrl: null,
    releaseDate: '1999-03-31',
    runtimeMinutes: 136,
    genres: ['Action', 'Sci-Fi'],
    collection: { tmdbId: 2344, name: 'Matrix Collection' },
    ...overrides,
  };
}

interface FakeState {
  movies: MovieRefreshRow[];
  collections: Array<{ id: string; tmdbId: number; name: string }>;
  updates: Array<{ movieId: string; values: MovieMetadataValues }>;
}

function fakeStore(state: Partial<FakeState> = {}): MovieRefreshStore & { state: FakeState } {
  const full: FakeState = { movies: [], collections: [], updates: [], ...state };
  let nextCol = 1;
  const store: MovieRefreshStore & { state: FakeState } = {
    state: full,
    listIdentifiedMovies: vi.fn(async () => full.movies),
    findCollectionByTmdbId: vi.fn(async (tmdbId: number) => {
      return full.collections.find((collection) => collection.tmdbId === tmdbId) ?? null;
    }),
    createCollection: vi.fn(async (row: { tmdbId: number; name: string }) => {
      const created = { id: `col-${nextCol++}`, ...row };
      full.collections.push(created);
      return created;
    }),
    updateMovieMetadata: vi.fn(async (movieId: string, values: MovieMetadataValues) => {
      full.updates.push({ movieId, values });
      const movie = full.movies.find((entry) => entry.id === movieId);
      if (movie) Object.assign(movie, values);
    }),
  };
  return store;
}

function movieRow(overrides: Partial<MovieRefreshRow> = {}): MovieRefreshRow {
  return { id: 'movie-1', tmdbId: 603, year: 1999, collectionId: null, ...overrides };
}

function fakeProvider(getMovie: MovieMetadataProvider['getMovie']): MovieMetadataProvider {
  return { searchMovies: vi.fn(), getMovie };
}

describe('toReleaseYear (issue #36)', () => {
  it('extracts the year from a valid TMDB release date', () => {
    expect(toReleaseYear('1999-03-31')).toBe(1999);
    expect(toReleaseYear('2026-12-13')).toBe(2026);
  });

  it('treats invalid dates as unknown', () => {
    expect(toReleaseYear(null)).toBeNull();
    expect(toReleaseYear('')).toBeNull();
    expect(toReleaseYear('1999')).toBeNull();
    expect(toReleaseYear('1999/03/31')).toBeNull();
    // Round-trip rejects calendar-invalid dates.
    expect(toReleaseYear('1999-02-30')).toBeNull();
    expect(toReleaseYear('2026-13-01')).toBeNull();
  });
});

describe('runMovieMetadataRefresh — write-through', () => {
  it('fills overview, poster and a new collection link in one pass', async () => {
    const store = fakeStore({ movies: [movieRow()] });
    const summary = await runMovieMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.state.collections).toEqual([
      { id: 'col-1', tmdbId: 2344, name: 'Matrix Collection' },
    ]);
    expect(store.state.updates).toEqual([
      {
        movieId: 'movie-1',
        values: {
          overview: 'A hacker discovers reality is a simulation.',
          posterUrl: 'https://image.example/poster.jpg',
          collectionId: 'col-1',
        },
      },
    ]);
    expect(summary).toEqual({
      moviesScanned: 1,
      moviesRefreshed: 1,
      moviesFailed: 0,
      moviesUpdated: 1,
      collectionsCreated: 1,
      moviesCollectionLinked: 1,
    });
  });

  it('never writes a null over an existing value, and skips empty writes entirely', async () => {
    const store = fakeStore({ movies: [movieRow()] });
    const summary = await runMovieMetadataRefresh(
      store,
      fakeProvider(async () =>
        meta({
          overview: null,
          posterUrl: null,
          releaseDate: null,
          collection: null,
        }),
      ),
    );

    expect(store.state.updates).toEqual([]);
    expect(summary).toEqual({
      moviesScanned: 1,
      moviesRefreshed: 1,
      moviesFailed: 0,
      moviesUpdated: 0,
      collectionsCreated: 0,
      moviesCollectionLinked: 0,
    });
  });

  it('backfills the year only when the row has none — the imported year wins', async () => {
    const noYear = fakeStore({ movies: [movieRow({ year: null })] });
    await runMovieMetadataRefresh(noYear, fakeProvider(async () => meta({ collection: null })));
    expect(noYear.state.updates[0]?.values.year).toBe(1999);

    const hasYear = fakeStore({ movies: [movieRow({ year: 1990 })] });
    await runMovieMetadataRefresh(
      hasYear,
      fakeProvider(async () =>
        meta({ overview: null, posterUrl: null, collection: null }),
      ),
    );
    // Every other value is null and the year exists — nothing to write.
    expect(hasYear.state.updates).toEqual([]);
  });

  it('reuses an existing collection row and counts no link change when already linked', async () => {
    const store = fakeStore({
      movies: [movieRow({ collectionId: 'col-9' })],
      collections: [{ id: 'col-9', tmdbId: 2344, name: 'Matrix Collection' }],
    });
    const summary = await runMovieMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.state.collections).toHaveLength(1);
    expect(store.state.updates).toEqual([
      {
        movieId: 'movie-1',
        values: {
          overview: 'A hacker discovers reality is a simulation.',
          posterUrl: 'https://image.example/poster.jpg',
        },
      },
    ]);
    expect(summary.collectionsCreated).toBe(0);
    expect(summary.moviesCollectionLinked).toBe(0);
    expect(summary.moviesUpdated).toBe(1);
  });

  it('moves a movie to a different provider-reported collection', async () => {
    const store = fakeStore({
      movies: [movieRow({ collectionId: 'col-old' })],
      collections: [{ id: 'col-old', tmdbId: 111, name: 'Old Franchise' }],
    });
    const summary = await runMovieMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.state.updates[0]?.values.collectionId).toBe('col-1');
    expect(summary.collectionsCreated).toBe(1);
    expect(summary.moviesCollectionLinked).toBe(1);
  });

  it('repopulates a corrected movie: cleared year and collection return from the new id', async () => {
    // #358: correcting a match nulls the old movie's year and collection;
    // the next refresh must rebuild both from the new provider id.
    const store = fakeStore({ movies: [movieRow({ year: null, collectionId: null })] });
    const summary = await runMovieMetadataRefresh(store, fakeProvider(async () => meta()));

    expect(store.state.updates).toEqual([
      {
        movieId: 'movie-1',
        values: {
          overview: 'A hacker discovers reality is a simulation.',
          posterUrl: 'https://image.example/poster.jpg',
          year: 1999,
          collectionId: 'col-1',
        },
      },
    ]);
    expect(summary.collectionsCreated).toBe(1);
    expect(summary.moviesCollectionLinked).toBe(1);
  });
});

describe('runMovieMetadataRefresh — failure isolation', () => {
  it('counts a movie the provider no longer knows as failed, never writes it', async () => {
    const store = fakeStore({ movies: [movieRow()] });
    const summary = await runMovieMetadataRefresh(store, fakeProvider(async () => null));

    expect(summary.moviesFailed).toBe(1);
    expect(summary.moviesRefreshed).toBe(0);
    expect(store.state.updates).toEqual([]);
  });

  it('keeps sweeping after one movie hits a provider error', async () => {
    const store = fakeStore({
      movies: [movieRow({ id: 'movie-1' }), movieRow({ id: 'movie-2', tmdbId: 348 })],
    });
    const getMovie = vi.fn(async (tmdbId: number) => {
      if (tmdbId === 603) throw new MovieMetadataError('rate_limited');
      return meta({ tmdbId: 348, title: 'Alien', collection: null });
    });
    const summary = await runMovieMetadataRefresh(store, fakeProvider(getMovie));

    expect(summary.moviesFailed).toBe(1);
    expect(summary.moviesRefreshed).toBe(1);
    expect(store.state.updates.map((update) => update.movieId)).toEqual(['movie-2']);
  });

  it('fails the job loudly on anything that is not a provider error', async () => {
    const store = fakeStore({ movies: [movieRow()] });
    await expect(
      runMovieMetadataRefresh(store, fakeProvider(async () => {
        throw new Error('bug');
      })),
    ).rejects.toThrow('bug');
  });
});