import { describe, expect, it } from 'vitest';
import { MOVIE_NAMING_DEFAULT_FORMAT } from '@mediarr/shared';
import { createMovieNamingService, MovieNamingError } from './service.js';
import type { MovieNamingPreviewRow, MovieNamingStore } from './store.js';

/** In-memory stand-in so naming logic is testable without a live Postgres. */
function createFakeStore(state: {
  format?: string | null;
  previewRow?: MovieNamingPreviewRow | null;
} = {}): MovieNamingStore & { written: string[] } {
  const full = {
    format: state.format ?? null,
    previewRow: state.previewRow ?? null,
  };
  const written: string[] = [];
  return {
    written,
    async getFormat() {
      return full.format;
    },
    async setFormat(format) {
      full.format = format;
      written.push(format);
    },
    async getMoviePreviewRow() {
      return full.previewRow;
    },
  };
}

const MATRIX_ROW: MovieNamingPreviewRow = {
  movieId: '22222222-2222-4222-8222-222222222222',
  title: 'The Matrix',
  year: 1999,
  path: '/data/media/movies/The Matrix (1999)',
};

async function expectError(promise: Promise<unknown>, status: number, code: string) {
  // Resolving instead of rejecting must fail the test, not pass silently.
  let caught: unknown;
  await promise.then(
    () => {
      caught = null;
    },
    (error: unknown) => {
      caught = error;
    },
  );
  expect(caught).toBeInstanceOf(MovieNamingError);
  const namingError = caught as MovieNamingError;
  expect(namingError.status).toBe(status);
  expect(namingError.code).toBe(code);
  return namingError;
}

describe('createMovieNamingService — format config', () => {
  it('falls back to the default format until one is stored', async () => {
    const service = createMovieNamingService({ store: createFakeStore() });
    expect(await service.getFormat()).toEqual({ format: MOVIE_NAMING_DEFAULT_FORMAT });
  });

  it('returns the stored format once set', async () => {
    const store = createFakeStore();
    const service = createMovieNamingService({ store });
    expect(await service.setFormat('{movie}')).toEqual({ format: '{movie}' });
    expect(store.written).toEqual(['{movie}']);
    expect(await service.getFormat()).toEqual({ format: '{movie}' });
  });

  it('trims before storing', async () => {
    const service = createMovieNamingService({ store: createFakeStore() });
    expect(await service.setFormat('  {movie}  ')).toEqual({ format: '{movie}' });
  });

  it('rejects unknown placeholders with 400 and the offending tokens', async () => {
    const service = createMovieNamingService({ store: createFakeStore() });
    const error = await expectError(
      service.setFormat('{movie} - {year} - {production year}'),
      400,
      'invalid_format',
    );
    expect(error.reason).toBe('unknown_placeholder');
    expect(error.unknownPlaceholders).toEqual(['{production year}']);
  });

  it('rejects over-long formats with 400 too_long', async () => {
    const service = createMovieNamingService({ store: createFakeStore() });
    const error = await expectError(
      service.setFormat(`{movie}${'x'.repeat(200)}`),
      400,
      'invalid_format',
    );
    expect(error.reason).toBe('too_long');
    expect(error.unknownPlaceholders).toBeUndefined();
  });
});

describe('createMovieNamingService — preview', () => {
  it('renders the filename and full path for an assigned movie', async () => {
    const service = createMovieNamingService({
      store: createFakeStore({ previewRow: MATRIX_ROW }),
    });
    expect(await service.preview(MATRIX_ROW.movieId)).toEqual({
      movieId: MATRIX_ROW.movieId,
      fileName: 'The Matrix (1999)',
      path: '/data/media/movies/The Matrix (1999)/The Matrix (1999)',
    });
  });

  it('previews an unassigned movie as the bare filename', async () => {
    const service = createMovieNamingService({
      store: createFakeStore({ previewRow: { ...MATRIX_ROW, path: null } }),
    });
    const preview = await service.preview(MATRIX_ROW.movieId);
    expect(preview.fileName).toBe('The Matrix (1999)');
    expect(preview.path).toBeNull();
  });

  it('uses the stored format when one exists', async () => {
    const store = createFakeStore({ previewRow: { ...MATRIX_ROW, year: null } });
    const service = createMovieNamingService({ store });
    await service.setFormat('{movie}');
    expect((await service.preview(MATRIX_ROW.movieId)).fileName).toBe('The Matrix');
  });

  it('renders a missing year as the empty string — never guessed', async () => {
    const service = createMovieNamingService({
      store: createFakeStore({ previewRow: { ...MATRIX_ROW, year: null, path: null } }),
    });
    // The default format keeps its separators — literal, predictable.
    expect((await service.preview(MATRIX_ROW.movieId)).fileName).toBe('The Matrix ()');
  });

  it('404s on an unknown movie', async () => {
    const service = createMovieNamingService({ store: createFakeStore() });
    await expectError(service.preview(MATRIX_ROW.movieId), 404, 'movie_not_found');
  });

  it('renders a format override live without storing it', async () => {
    const store = createFakeStore({ previewRow: MATRIX_ROW });
    const service = createMovieNamingService({ store });
    const preview = await service.preview(MATRIX_ROW.movieId, '{movie} [{year}]');
    expect(preview.fileName).toBe('The Matrix [1999]');
    expect(preview.path).toBe('/data/media/movies/The Matrix (1999)/The Matrix [1999]');
    expect(store.written).toEqual([]);
  });

  it('lets the override win over a stored format', async () => {
    const store = createFakeStore({ previewRow: MATRIX_ROW });
    const service = createMovieNamingService({ store });
    await service.setFormat('{year}');
    expect((await service.preview(MATRIX_ROW.movieId, '{movie}')).fileName).toBe('The Matrix');
  });

  it('validates the override exactly like a stored format', async () => {
    const service = createMovieNamingService({
      store: createFakeStore({ previewRow: MATRIX_ROW }),
    });
    const error = await expectError(
      service.preview(MATRIX_ROW.movieId, '{movie} - {production year}'),
      400,
      'invalid_format',
    );
    expect(error.reason).toBe('unknown_placeholder');
    expect(error.unknownPlaceholders).toEqual(['{production year}']);
  });

  it('rejects an invalid override before looking the movie up', async () => {
    const service = createMovieNamingService({ store: createFakeStore() });
    await expectError(service.preview(MATRIX_ROW.movieId, '  '), 400, 'invalid_format');
  });
});