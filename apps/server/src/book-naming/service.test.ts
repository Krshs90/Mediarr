import { describe, expect, it } from 'vitest';
import { BOOK_NAMING_DEFAULT_FORMAT } from '@mediarr/shared';
import { createBookNamingService, BookNamingError } from './service.js';
import type { BookNamingPreviewRow, BookNamingStore } from './store.js';

/** In-memory stand-in so naming logic is testable without a live Postgres. */
function createFakeStore(state: {
  format?: string | null;
  previewRow?: BookNamingPreviewRow | null;
} = {}): BookNamingStore & { written: string[] } {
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
    async getEditionPreviewRow() {
      return full.previewRow;
    },
  };
}

const EDITION_ROW: BookNamingPreviewRow = {
  editionId: '44444444-4444-4333-8333-444444444444',
  authorName: 'Andy Weir',
  bookTitle: 'The Martian',
  year: 2011,
  authorPath: '/data/media/books/Andy Weir',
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
  expect(caught).toBeInstanceOf(BookNamingError);
  const namingError = caught as BookNamingError;
  expect(namingError.status).toBe(status);
  expect(namingError.code).toBe(code);
  return namingError;
}

describe('createBookNamingService — format config', () => {
  it('falls back to the default format until one is stored', async () => {
    const service = createBookNamingService({ store: createFakeStore() });
    expect(await service.getFormat()).toEqual({ format: BOOK_NAMING_DEFAULT_FORMAT });
  });

  it('returns the stored format once set', async () => {
    const store = createFakeStore();
    const service = createBookNamingService({ store });
    expect(await service.setFormat('{author}')).toEqual({ format: '{author}' });
    expect(store.written).toEqual(['{author}']);
    expect(await service.getFormat()).toEqual({ format: '{author}' });
  });

  it('trims before storing', async () => {
    const service = createBookNamingService({ store: createFakeStore() });
    expect(await service.setFormat('  {author}  ')).toEqual({ format: '{author}' });
  });

  it('rejects unknown placeholders with 400 and the offending tokens', async () => {
    const service = createBookNamingService({ store: createFakeStore() });
    const error = await expectError(
      service.setFormat('{author} - {isbn}'),
      400,
      'invalid_format',
    );
    expect(error.reason).toBe('unknown_placeholder');
    expect(error.unknownPlaceholders).toEqual(['{isbn}']);
  });

  it('rejects over-long formats with 400 too_long', async () => {
    const service = createBookNamingService({ store: createFakeStore() });
    const error = await expectError(
      service.setFormat(`${'{author}'}${'x'.repeat(200)}`),
      400,
      'invalid_format',
    );
    expect(error.reason).toBe('too_long');
    expect(error.unknownPlaceholders).toBeUndefined();
  });
});

describe('createBookNamingService — preview', () => {
  it('renders the filename and author-folder path for an assigned author', async () => {
    const service = createBookNamingService({
      store: createFakeStore({ previewRow: EDITION_ROW }),
    });
    expect(await service.preview(EDITION_ROW.editionId)).toEqual({
      editionId: EDITION_ROW.editionId,
      fileName: 'Andy Weir - The Martian',
      path: '/data/media/books/Andy Weir/Andy Weir - The Martian',
    });
  });

  it('previews an unassigned author as the bare filename', async () => {
    const service = createBookNamingService({
      store: createFakeStore({ previewRow: { ...EDITION_ROW, authorPath: null } }),
    });
    const preview = await service.preview(EDITION_ROW.editionId);
    expect(preview.fileName).toBe('Andy Weir - The Martian');
    expect(preview.path).toBeNull();
  });

  it('uses the stored format when one exists', async () => {
    const store = createFakeStore({ previewRow: { ...EDITION_ROW, year: null } });
    const service = createBookNamingService({ store });
    await service.setFormat('{title}');
    expect((await service.preview(EDITION_ROW.editionId)).fileName).toBe('The Martian');
  });

  it('renders missing values as the empty string — never guessed', async () => {
    const store = createFakeStore({
      previewRow: { ...EDITION_ROW, year: null, authorPath: null },
    });
    const service = createBookNamingService({ store });
    await service.setFormat('{author} - {title} ({year})');
    // The format keeps its separators — literal, predictable.
    expect((await service.preview(EDITION_ROW.editionId)).fileName).toBe(
      'Andy Weir - The Martian ()',
    );
  });

  it('404s on an unknown edition', async () => {
    const service = createBookNamingService({ store: createFakeStore() });
    await expectError(service.preview(EDITION_ROW.editionId), 404, 'edition_not_found');
  });

  it('renders a format override live without storing it', async () => {
    const store = createFakeStore({ previewRow: EDITION_ROW });
    const service = createBookNamingService({ store });
    const preview = await service.preview(EDITION_ROW.editionId, '{author} [{year}]');
    expect(preview.fileName).toBe('Andy Weir [2011]');
    expect(preview.path).toBe('/data/media/books/Andy Weir/Andy Weir [2011]');
    expect(store.written).toEqual([]);
  });

  it('lets the override win over a stored format', async () => {
    const store = createFakeStore({ previewRow: EDITION_ROW });
    const service = createBookNamingService({ store });
    await service.setFormat('{year}');
    expect((await service.preview(EDITION_ROW.editionId, '{author}')).fileName).toBe('Andy Weir');
  });

  it('validates the override exactly like a stored format', async () => {
    const service = createBookNamingService({
      store: createFakeStore({ previewRow: EDITION_ROW }),
    });
    const error = await expectError(
      service.preview(EDITION_ROW.editionId, '{author} - {isbn}'),
      400,
      'invalid_format',
    );
    expect(error.reason).toBe('unknown_placeholder');
    expect(error.unknownPlaceholders).toEqual(['{isbn}']);
  });

  it('rejects an invalid override before looking the edition up', async () => {
    const service = createBookNamingService({ store: createFakeStore() });
    await expectError(service.preview(EDITION_ROW.editionId, '  '), 400, 'invalid_format');
  });
});
