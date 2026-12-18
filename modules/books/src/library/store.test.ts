import { describe, expect, it } from 'vitest';
import {
  parseBookFileQualityOrNull,
  toBookAuthorDto,
  toBookDto,
  toBookEditionDto,
  toBookWantedEditionDto,
  type BookAuthorLibraryRow,
  type BookEditionCandidateRow,
  type BookLibraryRow,
} from './store.js';

/**
 * Pure mapper coverage for the books library store (#46) — the books
 * counterpart of the movies store test (#36). The library-view routes
 * validate and serialize DTO-shaped store results, so the never-guessed
 * quality-slot rule is pinned here, where the serialization lives.
 */

function editionRow(overrides: Partial<BookEditionCandidateRow> = {}): BookEditionCandidateRow {
  return {
    id: 'edition-1',
    bookId: 'book-1',
    editionKey: 'OL33891995M',
    isbn10: '054792822X',
    isbn13: '9780547928227',
    format: 'epub',
    mediaItemId: 'mi-1',
    filePath: '/data/media/books/J.R.R. Tolkien/The Hobbit.epub',
    quality: { format: 'epub', gradedFrom: 'filename' },
    authorQualityProfileId: null,
    authorName: 'J.R.R. Tolkien',
    bookTitle: 'The Hobbit',
    ...overrides,
  };
}

function authorRow(overrides: Partial<BookAuthorLibraryRow> = {}): BookAuthorLibraryRow {
  return {
    id: 'author-1',
    authorKey: 'OL26320A',
    name: 'J.R.R. Tolkien',
    sortName: null,
    monitored: true,
    path: null,
    qualityProfileId: null,
    createdAt: new Date('2026-12-15T00:00:00.000Z'),
    ...overrides,
  };
}

function bookRow(overrides: Partial<BookLibraryRow> = {}): BookLibraryRow {
  return {
    id: 'book-1',
    authorId: 'author-1',
    title: 'The Hobbit',
    workKey: 'OL27482W',
    year: 1937,
    monitored: true,
    createdAt: new Date('2026-12-15T00:00:00.000Z'),
    ...overrides,
  };
}

describe('toBookEditionDto — quality slot (issue #45)', () => {
  it('passes a graded quality through for the UI badges', () => {
    const dto = toBookEditionDto(editionRow());
    expect(dto.quality).toEqual({ format: 'epub', gradedFrom: 'filename' });
  });

  it('reports editions without a grade as null quality', () => {
    expect(toBookEditionDto(editionRow({ quality: null })).quality).toBeNull();
  });

  // The jsonb slot predates the BOOK_FILE_QUALITY contract and can hold
  // anything; a shape that doesn't validate is ungraded, never guessed —
  // the same rule the movie serializer pins (#36).
  it('reports malformed or incomplete jsonb as null instead of guessing', () => {
    const cases: Array<[string, unknown]> = [
      ['missing gradedFrom', { format: 'epub' }],
      ['unknown format', { format: 'fb2', gradedFrom: 'filename' }],
      ['wrong gradedFrom', { format: 'epub', gradedFrom: 'probe' }],
      ['not an object', 'epub'],
      ['array', []],
    ];
    for (const [name, quality] of cases) {
      expect(toBookEditionDto(editionRow({ quality })).quality, name).toBeNull();
    }
  });

  it('passes the row fields through untouched', () => {
    expect(toBookEditionDto(editionRow())).toEqual({
      id: 'edition-1',
      bookId: 'book-1',
      editionKey: 'OL33891995M',
      isbn10: '054792822X',
      isbn13: '9780547928227',
      format: 'epub',
      mediaItemId: 'mi-1',
      filePath: '/data/media/books/J.R.R. Tolkien/The Hobbit.epub',
      quality: { format: 'epub', gradedFrom: 'filename' },
    });
  });
});

describe('toBookWantedEditionDto (issue #46)', () => {
  it('spreads the edition fields and adds the hierarchy context', () => {
    expect(toBookWantedEditionDto(editionRow())).toEqual({
      ...toBookEditionDto(editionRow()),
      authorName: 'J.R.R. Tolkien',
      bookTitle: 'The Hobbit',
    });
  });
});

describe('toBookAuthorDto / toBookDto (issue #46)', () => {
  it('serializes createdAt as ISO-8601 and keeps the rest of the row intact', () => {
    expect(toBookAuthorDto(authorRow())).toEqual({
      id: 'author-1',
      authorKey: 'OL26320A',
      name: 'J.R.R. Tolkien',
      sortName: null,
      monitored: true,
      path: null,
      qualityProfileId: null,
      createdAt: '2026-12-15T00:00:00.000Z',
    });
    expect(toBookDto(bookRow())).toEqual({
      id: 'book-1',
      authorId: 'author-1',
      title: 'The Hobbit',
      workKey: 'OL27482W',
      year: 1937,
      monitored: true,
      createdAt: '2026-12-15T00:00:00.000Z',
    });
  });
});

describe('parseBookFileQualityOrNull', () => {
  it('validates the graded shape and nothing else', () => {
    expect(parseBookFileQualityOrNull({ format: 'mobi', gradedFrom: 'filename' })).toEqual({
      format: 'mobi',
      gradedFrom: 'filename',
    });
    expect(parseBookFileQualityOrNull(null)).toBeNull();
    expect(parseBookFileQualityOrNull('garbage')).toBeNull();
  });
});