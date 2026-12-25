import { describe, expect, it, vi } from 'vitest';
import { runMovieImport } from './engine.js';
import type { MovieFileWrite, MovieImportItemRow, MovieImportStore } from './store.js';

interface FakeState {
  items: MovieImportItemRow[];
  movies: Array<{
    id: string;
    title: string;
    tmdbId: number | null;
    year: number | null;
    /** Omitted by tests that don't care about the item link; reads as null. */
    mediaItemId?: string | null;
  }>;
  writes: MovieFileWrite[];
}

function fakeStore(state: Partial<FakeState> = {}): MovieImportStore & { state: FakeState } {
  const full: FakeState = { items: [], movies: [], writes: [], ...state };
  let nextId = 1;
  const movieRow = (movie: FakeState['movies'][number]) => ({
    id: movie.id,
    tmdbId: movie.tmdbId,
    year: movie.year,
    mediaItemId: movie.mediaItemId ?? null,
  });
  const store: MovieImportStore & { state: FakeState } = {
    state: full,
    listMovieItems: vi.fn(async () => full.items),
    findMovieByTmdbId: vi.fn(async (tmdbId: number) => {
      const match = full.movies.find((movie) => movie.tmdbId === tmdbId) ?? null;
      return match ? movieRow(match) : null;
    }),
    findMoviesByTitle: vi.fn(async (title: string) =>
      full.movies
        .filter((movie) => movie.title === title)
        .map(movieRow),
    ),
    createMovie: vi.fn(async (row: { title: string; tmdbId: number | null; year: number | null }) => {
      const created = { id: `movie-${nextId++}`, ...row };
      full.movies.push(created);
      return movieRow(created);
    }),
    updateMovieFile: vi.fn(async (write: MovieFileWrite) => {
      full.writes.push(write);
    }),
    backfillMovieTmdbId: vi.fn(async (movieId: string, tmdbId: number) => {
      // Mirror the real store: skip when another row holds the id (UNIQUE),
      // and set-when-null so an existing id is never overwritten.
      const holder = full.movies.find(
        (movie) => movie.tmdbId === tmdbId && movie.id !== movieId,
      );
      if (holder !== undefined) {
        return false;
      }
      const row = full.movies.find((movie) => movie.id === movieId);
      if (row === undefined || row.tmdbId !== null) {
        return false;
      }
      row.tmdbId = tmdbId;
      return true;
    }),
  };
  return store;
}

function item(
  id: string,
  details: Record<string, unknown> | null,
  overrides: Partial<MovieImportItemRow> = {},
): MovieImportItemRow {
  return { id, title: 'The Matrix', year: null, details, ...overrides };
}

describe('runMovieImport — attribution', () => {
  it('imports a fully-reported jellyfin-style movie', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/movies/The.Matrix.1999.1080p.BluRay.x264.mkv',
          providerIds: { Tmdb: '603', Imdb: 'tt0133093' },
        }, { year: 1999 }),
      ],
    });
    const summary = await runMovieImport(store);

    expect(store.state.movies).toEqual([
      { id: 'movie-1', title: 'The Matrix', tmdbId: 603, year: 1999 },
    ]);
    expect(store.state.writes).toEqual([
      {
        movieId: 'movie-1',
        mediaItemId: 'mi-1',
        filePath: '/data/movies/The.Matrix.1999.1080p.BluRay.x264.mkv',
        quality: { resolution: '1080p', source: 'bluray', gradedFrom: 'filename' },
      },
    ]);
    expect(summary).toEqual({
      itemsScanned: 1,
      moviesCreated: 1,
      moviesMatched: 0,
      moviesGraded: 1,
      moviesYearFromFilename: 0,
      moviesTmdbBackfilled: 0,
      unparsed: [],
      parseSuccessRate: 1,
    });
  });

  it('accepts provider ids as JSON numbers, not just numeric strings', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/movies/Movie.mkv', providerIds: { Tmdb: 603 } })],
    });
    await runMovieImport(store);

    expect(store.state.movies[0]?.tmdbId).toBe(603);
  });

  it('lets the server year win over the filename year', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/movies/The.Matrix.2021.1080p.WEB-DL.mkv' }, { year: 1999 }),
      ],
    });
    const summary = await runMovieImport(store);

    expect(store.state.movies[0]?.year).toBe(1999);
    expect(summary.moviesYearFromFilename).toBe(0);
  });

  it('backfills the year from the filename when the server has none', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/movies/Some.Movie.1998.720p.WEB-DL.mkv' })],
    });
    const summary = await runMovieImport(store);

    expect(store.state.movies[0]?.year).toBe(1998);
    expect(summary.moviesYearFromFilename).toBe(1);
    expect(summary.moviesGraded).toBe(1);
  });

  it('matches by provider id without consulting the title', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/movies/Alien.1979.1080p.BluRay.mkv', providerIds: { Tmdb: 348 } }, { title: 'Alien' }),
      ],
    });
    store.state.movies.push({ id: 'movie-9', title: 'Alien', tmdbId: 348, year: 1979 });
    const summary = await runMovieImport(store);

    expect(summary.moviesMatched).toBe(1);
    expect(summary.moviesCreated).toBe(0);
    expect(store.state.writes).toHaveLength(1);
    expect(store.state.writes[0]?.movieId).toBe('movie-9');
  });

  it('falls through to the title match when the provider id is unknown', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/movies/Heat.1995.720p.DVD.mkv', providerIds: { Tmdb: 942934 } }, { title: 'Heat' }),
      ],
    });
    store.state.movies.push({ id: 'movie-heat', title: 'Heat', tmdbId: null, year: 1995 });
    const summary = await runMovieImport(store);

    expect(summary.moviesMatched).toBe(1);
    expect(store.state.writes[0]?.movieId).toBe('movie-heat');
  });

  it('matches by exact title when no provider id is reported', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/movies/Heat.mkv' }, { title: 'Heat' })],
    });
    store.state.movies.push({ id: 'movie-heat', title: 'Heat', tmdbId: null, year: 1995 });
    const summary = await runMovieImport(store);

    expect(summary.moviesMatched).toBe(1);
    expect(summary.moviesCreated).toBe(0);
  });

  it('breaks remake ties with a known year', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/movies/Alien.mkv' }, { title: 'Alien', year: 2024 })],
    });
    store.state.movies.push(
      { id: 'movie-1979', title: 'Alien', tmdbId: null, year: 1979 },
      { id: 'movie-2024', title: 'Alien', tmdbId: null, year: 2024 },
    );
    const summary = await runMovieImport(store);

    expect(store.state.writes[0]?.movieId).toBe('movie-2024');
    expect(summary.moviesMatched).toBe(1);
    expect(summary.unparsed).toEqual([]);
  });

  it('reports an unresolved title tie instead of guessing between copies', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/movies/Alien.mkv' }, { title: 'Alien' })],
    });
    store.state.movies.push(
      { id: 'movie-1979', title: 'Alien', tmdbId: null, year: 1979 },
      { id: 'movie-2024', title: 'Alien', tmdbId: null, year: 2024 },
    );
    const summary = await runMovieImport(store);

    expect(summary.unparsed).toEqual([{ itemId: 'mi-1', reason: 'ambiguous_title' }]);
    expect(store.state.writes).toEqual([]);
    expect(store.state.movies).toHaveLength(2);
    expect(summary.parseSuccessRate).toBe(0);
  });

  it('reports a year that matches no copy as ambiguous, never a coin flip', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/movies/Alien.mkv' }, { title: 'Alien', year: 2016 })],
    });
    store.state.movies.push(
      { id: 'movie-1979', title: 'Alien', tmdbId: null, year: 1979 },
      { id: 'movie-2024', title: 'Alien', tmdbId: null, year: 2024 },
    );
    const summary = await runMovieImport(store);

    expect(summary.unparsed).toEqual([{ itemId: 'mi-1', reason: 'ambiguous_title' }]);
    expect(store.state.writes).toEqual([]);
  });

  it('matches a second item to the row created for the same identity in one run', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/movies/The.Matrix.1999.1080p.BluRay.mkv', providerIds: { Tmdb: 603 } }, { year: 1999 }),
        item('mi-2', { filePath: '/data/movies/The.Matrix.1999.720p.WEB-DL.mkv', providerIds: { Tmdb: 603 } }, { year: 1999 }),
      ],
    });
    const summary = await runMovieImport(store);

    expect(summary.moviesCreated).toBe(1);
    expect(summary.moviesMatched).toBe(1);
    expect(store.state.writes.map((write) => write.movieId)).toEqual(['movie-1', 'movie-1']);
  });

  it('matches a second item by title when the first created the row', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/movies/Heat.mkv' }, { title: 'Heat' }),
        item('mi-2', { filePath: '/data/movies/Heat.1080p.mkv' }, { title: 'Heat' }),
      ],
    });
    const summary = await runMovieImport(store);

    expect(summary.moviesCreated).toBe(1);
    expect(summary.moviesMatched).toBe(1);
    expect(store.state.writes.map((write) => write.movieId)).toEqual(['movie-1', 'movie-1']);
  });

  it('creates separate rows when a lone title match has a conflicting year or TMDB id (#276)', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          { filePath: '/data/movies/Dune.1984.1080p.BluRay.mkv', providerIds: { Tmdb: 841 } },
          { title: 'Dune', year: 1984 },
        ),
        item(
          'mi-2',
          { filePath: '/data/movies/Dune.2021.2160p.WEB-DL.mkv', providerIds: { Tmdb: 438631 } },
          { title: 'Dune', year: 2021 },
        ),
      ],
    });
    const summary = await runMovieImport(store);

    expect(summary.moviesCreated).toBe(2);
    expect(summary.moviesMatched).toBe(0);
    expect(summary.unparsed).toEqual([]);
    expect(store.state.movies).toEqual([
      { id: 'movie-1', title: 'Dune', tmdbId: 841, year: 1984 },
      { id: 'movie-2', title: 'Dune', tmdbId: 438631, year: 2021 },
    ]);
    expect(store.state.writes.map((write) => write.movieId)).toEqual(['movie-1', 'movie-2']);
  });

  it('creates a separate row when only the year conflicts on a lone title match (#276)', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/movies/Dune.2021.mkv' }, { title: 'Dune', year: 2021 })],
    });
    store.state.movies.push({ id: 'movie-1984', title: 'Dune', tmdbId: null, year: 1984 });
    const summary = await runMovieImport(store);

    expect(summary.moviesCreated).toBe(1);
    expect(summary.moviesMatched).toBe(0);
    expect(store.state.movies).toHaveLength(2);
    expect(store.state.writes[0]?.movieId).toBe('movie-1');
  });

  it('creates a separate row when only the TMDB id conflicts on a lone title match (#276)', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          { filePath: '/data/movies/Dune.mkv', providerIds: { Tmdb: 438631 } },
          { title: 'Dune', year: null },
        ),
      ],
    });
    store.state.movies.push({ id: 'movie-841', title: 'Dune', tmdbId: 841, year: null });
    const summary = await runMovieImport(store);

    expect(summary.moviesCreated).toBe(1);
    expect(summary.moviesMatched).toBe(0);
    expect(store.state.movies).toHaveLength(2);
    expect(store.state.writes[0]?.movieId).toBe('movie-1');
  });

  it('reports items without a file path as no_file', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', null, { year: 1999 }),
        item('mi-2', { providerIds: { Tmdb: 603 } }, { year: 1999 }),
      ],
    });
    const summary = await runMovieImport(store);

    expect(summary.unparsed).toEqual([
      { itemId: 'mi-1', reason: 'no_file' },
      { itemId: 'mi-2', reason: 'no_file' },
    ]);
    expect(store.state.movies).toEqual([]);
    expect(store.state.writes).toEqual([]);
    expect(summary.parseSuccessRate).toBe(0);
  });
});

describe('runMovieImport — same movie despite a conflict (#276)', () => {
  const heat = (id: string, tmdb: number | null, year: number | null, file = `${id}.mkv`) =>
    item(
      id,
      { filePath: `/data/movies/${file}`, ...(tmdb === null ? {} : { providerIds: { Tmdb: tmdb } }) },
      { title: 'Heat', year },
    );

  it('keeps a manually re-identified movie when the server still reports the old id', async () => {
    const store = fakeStore({ items: [heat('mi-1', 100, 1995)] });
    store.state.movies.push({
      id: 'movie-heat', title: 'Heat', tmdbId: 200, year: null, mediaItemId: 'mi-1',
    });
    const summary = await runMovieImport(store);

    expect(summary.moviesCreated).toBe(0);
    expect(store.state.writes.map((write) => write.movieId)).toEqual(['movie-heat']);
    expect(store.state.movies[0]?.tmdbId).toBe(200);
  });

  it('keeps every file of a re-identified movie on its row, whichever comes first', async () => {
    const store = fakeStore({ items: [heat('mi-2', 100, 1995), heat('mi-1', 100, 1995)] });
    store.state.movies.push({
      id: 'movie-heat', title: 'Heat', tmdbId: 200, year: null, mediaItemId: 'mi-1',
    });
    const summary = await runMovieImport(store);

    expect(summary.moviesCreated).toBe(0);
    expect(store.state.writes.map((write) => write.movieId)).toEqual(['movie-heat', 'movie-heat']);
  });

  it('keeps a movie whose year was corrected on the server', async () => {
    const store = fakeStore({ items: [heat('mi-1', null, 1995)] });
    store.state.movies.push({
      id: 'movie-heat', title: 'Heat', tmdbId: null, year: 1986, mediaItemId: 'mi-1',
    });
    const summary = await runMovieImport(store);

    expect(summary.moviesCreated).toBe(0);
    expect(store.state.writes[0]?.movieId).toBe('movie-heat');
  });

  it.each([
    ['TMDB ids', 841, 438631],
    ['years alone', null, null],
  ])('separates a row #276 linked to the wrong remake, by %s', async (_label, oldId, newId) => {
    // The 2021 film overwrote the 1984 row's file; both items are present.
    const store = fakeStore({ items: [heat('mi-2021', newId, 2021), heat('mi-1984', oldId, 1984)] });
    store.state.movies.push({
      id: 'movie-1984', title: 'Heat', tmdbId: oldId, year: 1984, mediaItemId: 'mi-2021',
    });
    const summary = await runMovieImport(store);

    expect(summary.moviesCreated).toBe(1);
    expect(store.state.writes.map((write) => [write.mediaItemId, write.movieId])).toEqual([
      ['mi-2021', 'movie-1'],
      ['mi-1984', 'movie-1984'],
    ]);
  });

  it('does not read a year in the title as a conflicting release year', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/movies/Blade Runner 2049.mkv' }, { title: 'Blade Runner 2049' }),
      ],
    });
    store.state.movies.push({ id: 'movie-br', title: 'Blade Runner 2049', tmdbId: 335984, year: 2017 });
    const summary = await runMovieImport(store);

    expect(summary.moviesCreated).toBe(0);
    expect(store.state.writes[0]?.movieId).toBe('movie-br');
  });

  it('still separates remakes by a filename year that is not in the title', async () => {
    const store = fakeStore({ items: [heat('mi-1', null, null, 'Heat.1995.mkv')] });
    store.state.movies.push({ id: 'movie-1986', title: 'Heat', tmdbId: null, year: 1986 });
    const summary = await runMovieImport(store);

    expect(summary.moviesCreated).toBe(1);
  });

  it('sees an id backfilled earlier in the same run', async () => {
    const store = fakeStore({ items: [heat('mi-1984', 841, 1984), heat('mi-2021', 438631, 2021)] });
    store.state.movies.push({ id: 'movie-old', title: 'Heat', tmdbId: null, year: null });
    const summary = await runMovieImport(store);

    expect(summary.moviesTmdbBackfilled).toBe(1);
    expect(summary.moviesCreated).toBe(1);
    expect(store.state.writes.map((write) => write.movieId)).toEqual(['movie-old', 'movie-1']);
  });
});

describe('runMovieImport — TMDB id backfill (#357)', () => {
  it('fills a TMDB id onto a title-matched row the library lacked', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/movies/Heat.1995.720p.DVD.mkv', providerIds: { Tmdb: 942934 } }, { title: 'Heat' }),
      ],
    });
    store.state.movies.push({ id: 'movie-heat', title: 'Heat', tmdbId: null, year: 1995 });
    const summary = await runMovieImport(store);

    expect(summary.moviesTmdbBackfilled).toBe(1);
    expect(store.state.movies[0]?.tmdbId).toBe(942934);
    expect(store.state.writes[0]?.movieId).toBe('movie-heat');
  });

  it('never overwrites an id the row already carries', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/movies/Heat.1995.mkv', providerIds: { Tmdb: 200 } }, { title: 'Heat' }),
      ],
    });
    store.state.movies.push({ id: 'movie-heat', title: 'Heat', tmdbId: 100, year: 1995 });
    const summary = await runMovieImport(store);

    expect(summary.moviesTmdbBackfilled).toBe(0);
    expect(store.state.movies[0]?.tmdbId).toBe(100);
    expect(store.backfillMovieTmdbId).not.toHaveBeenCalled();
  });

  it('never adopts the id of a same-titled movie from a different year', async () => {
    // The lone title match is not proof of identity: the 1986 remake must
    // not stamp its id onto the id-less 1995 row, where nothing would ever
    // correct it.
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/movies/Heat.1986.mkv', providerIds: { Tmdb: 9999 } }, { title: 'Heat', year: 1986 }),
      ],
    });
    store.state.movies.push({ id: 'movie-heat', title: 'Heat', tmdbId: null, year: 1995 });
    const summary = await runMovieImport(store);

    expect(summary.moviesTmdbBackfilled).toBe(0);
    expect(store.state.movies[0]?.tmdbId).toBeNull();
    expect(store.backfillMovieTmdbId).not.toHaveBeenCalled();
  });

  it('backfills when the matched row has no year to contradict the item', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/movies/Heat.1995.mkv', providerIds: { Tmdb: 949 } }, { title: 'Heat', year: 1995 }),
      ],
    });
    store.state.movies.push({ id: 'movie-heat', title: 'Heat', tmdbId: null, year: null });
    const summary = await runMovieImport(store);

    expect(summary.moviesTmdbBackfilled).toBe(1);
    expect(store.state.movies[0]?.tmdbId).toBe(949);
  });

  it('matches a second item to the backfilled row instead of backfilling twice', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/movies/The.Matrix.1999.1080p.BluRay.mkv', providerIds: { Tmdb: 603 } }, { year: 1999 }),
        item('mi-2', { filePath: '/data/movies/The.Matrix.1999.720p.WEB-DL.mkv', providerIds: { Tmdb: 603 } }, { year: 1999 }),
      ],
    });
    store.state.movies.push({ id: 'movie-matrix', title: 'The Matrix', tmdbId: null, year: 1999 });
    const summary = await runMovieImport(store);

    expect(summary.moviesTmdbBackfilled).toBe(1);
    expect(summary.moviesMatched).toBe(2);
    expect(store.state.writes.map((write) => write.movieId)).toEqual(['movie-matrix', 'movie-matrix']);
    expect(store.state.movies[0]?.tmdbId).toBe(603);
  });
});

describe('runMovieImport — quality', () => {
  it('never guesses quality when no tokens parse — the item is still attributed', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/movies/Some.Movie.1998.mkv' })],
    });
    const summary = await runMovieImport(store);

    expect(store.state.writes[0]?.quality).toBeNull();
    expect(summary.moviesGraded).toBe(0);
    expect(summary.parseSuccessRate).toBe(1);
  });

  it('grades quality from filename tokens only', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/movies/Movie.2020.2160p.WEB-DL.mkv' })],
    });
    await runMovieImport(store);

    expect(store.state.writes[0]?.quality).toEqual({
      resolution: '2160p',
      source: 'web',
      gradedFrom: 'filename',
    });
  });
});

describe('runMovieImport — summary', () => {
  it('reports a null success rate when nothing was scanned', async () => {
    const summary = await runMovieImport(fakeStore());

    expect(summary).toEqual({
      itemsScanned: 0,
      moviesCreated: 0,
      moviesMatched: 0,
      moviesGraded: 0,
      moviesYearFromFilename: 0,
      moviesTmdbBackfilled: 0,
      unparsed: [],
      parseSuccessRate: null,
    });
  });
});