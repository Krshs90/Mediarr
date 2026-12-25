import { describe, expect, it, vi } from 'vitest';
import type { BookFileQuality } from '@mediarr/shared';
import { runBooksImport } from './engine.js';
import type {
  BookEditionWrite,
  BooksImportItemRow,
  BooksImportStore,
} from './store.js';

interface FakeAuthor {
  id: string;
  name: string;
}

interface FakeBook {
  id: string;
  authorId: string;
  title: string;
  year: number | null;
}

interface FakeEdition {
  id: string;
  bookId: string;
  mediaItemId: string | null;
  filePath: string;
  format: string | null;
  /** Graded quality (#45); null when the file's extension doesn't parse. */
  quality: BookFileQuality | null;
  isbn10: string | null;
  isbn13: string | null;
}

interface FakeState {
  items: BooksImportItemRow[];
  authors: FakeAuthor[];
  books: FakeBook[];
  editions: FakeEdition[];
  writes: BookEditionWrite[];
}

function fakeStore(state: Partial<FakeState> = {}): BooksImportStore & { state: FakeState } {
  const full: FakeState = {
    items: [],
    authors: [],
    books: [],
    editions: [],
    writes: [],
    ...state,
  };
  // Counters continue past any pre-seeded rows (authored as author-1,
  // book-1, edition-1, …) so created ids never collide with fixtures.
  let nextAuthorId = full.authors.length + 1;
  let nextBookId = full.books.length + 1;
  let nextEditionId = full.editions.length + 1;
  const store: BooksImportStore & { state: FakeState } = {
    state: full,
    listBookItems: vi.fn(async () => full.items),
    findAuthorByName: vi.fn(async (name: string) => {
      const match = full.authors.find((author) => author.name === name) ?? null;
      return match ? { id: match.id, name: match.name } : null;
    }),
    createAuthor: vi.fn(async (row: { name: string }) => {
      const created = { id: `author-${nextAuthorId++}`, name: row.name };
      full.authors.push(created);
      return { id: created.id, name: created.name };
    }),
    findBookRefsByIsbn: vi.fn(async (isbn13: string | null, isbn10: string | null) => {
      if (isbn13 === null && isbn10 === null) {
        return [];
      }
      const seen = new Set<string>();
      const refs: Array<{ bookId: string; authorId: string }> = [];
      for (const edition of full.editions) {
        const hit =
          (isbn13 !== null && edition.isbn13 === isbn13) ||
          (isbn10 !== null && edition.isbn10 === isbn10);
        if (!hit || seen.has(edition.bookId)) {
          continue;
        }
        seen.add(edition.bookId);
        const book = full.books.find((candidate) => candidate.id === edition.bookId);
        if (book !== undefined) {
          refs.push({ bookId: book.id, authorId: book.authorId });
        }
      }
      return refs;
    }),
    findBooksByTitle: vi.fn(async (authorId: string, title: string) =>
      full.books
        .filter((book) => book.authorId === authorId && book.title === title)
        .map((book) => ({
          id: book.id,
          authorId: book.authorId,
          title: book.title,
          year: book.year,
        })),
    ),
    createBook: vi.fn(
      async (row: { authorId: string; title: string; year: number | null }) => {
        const created = { id: `book-${nextBookId++}`, ...row };
        full.books.push(created);
        return {
          id: created.id,
          authorId: created.authorId,
          title: created.title,
          year: created.year,
        };
      },
    ),
    upsertEdition: vi.fn(async (write: BookEditionWrite) => {
      full.writes.push(write);
      // Mirrors the real store's find-then-write: the link and path always
      // refresh; format/ISBNs fill holes, never wipe.
      const existing = full.editions.find(
        (edition) => edition.mediaItemId === write.mediaItemId,
      );
      if (existing !== undefined) {
        existing.bookId = write.bookId;
        existing.filePath = write.filePath;
        // The grade follows the file's current extension (#45) — always
        // refreshed, mirroring the real store and the music upsert (#41).
        existing.quality = write.quality;
        if (write.format !== null) {
          existing.format = write.format;
        }
        if (write.isbn10 !== null) {
          existing.isbn10 = write.isbn10;
        }
        if (write.isbn13 !== null) {
          existing.isbn13 = write.isbn13;
        }
        return;
      }
      full.editions.push({
        id: `edition-${nextEditionId++}`,
        bookId: write.bookId,
        mediaItemId: write.mediaItemId,
        filePath: write.filePath,
        format: write.format,
        quality: write.quality,
        isbn10: write.isbn10,
        isbn13: write.isbn13,
      });
    }),
    findEditionByMediaItem: vi.fn(async (mediaItemId: string) => {
      const match =
        full.editions.find((edition) => edition.mediaItemId === mediaItemId) ?? null;
      return match ? { id: match.id, bookId: match.bookId } : null;
    }),
    countEditionsForBook: vi.fn(async (bookId: string) =>
      full.editions.filter((edition) => edition.bookId === bookId).length,
    ),
    deleteBook: vi.fn(async (id: string) => {
      const had = full.books.some((book) => book.id === id);
      full.books = full.books.filter((book) => book.id !== id);
      // The real store cascades to editions; an emptied book has nothing
      // to cascade, but mirror it so the fake can't drift from the schema.
      full.editions = full.editions.filter((edition) => edition.bookId !== id);
      return had;
    }),
    deleteSupersededEditionShells: vi.fn(async () => {
      // The real store also requires editionKey IS NULL; fake editions
      // never carry a key.
      const linked = full.editions.filter((edition) => edition.mediaItemId !== null);
      const doomed = full.editions.filter(
        (edition) =>
          edition.mediaItemId === null &&
          linked.some(
            (other) =>
              other.bookId === edition.bookId ||
              (other.filePath !== null && other.filePath === edition.filePath),
          ),
      );
      full.editions = full.editions.filter((edition) => !doomed.includes(edition));
      return doomed.map((edition) => edition.bookId);
    }),
  };
  return store;
}

function item(
  id: string,
  details: Record<string, unknown> | null,
  overrides: Partial<BooksImportItemRow> = {},
): BooksImportItemRow {
  return { id, title: 'A Title', year: null, details, ...overrides };
}

const RIORDAN_PATH =
  '/data/media/books/Rick Riordan/Daughter of the Deep/Rick Riordan - Daughter of the Deep.epub';

describe('runBooksImport — attribution', () => {
  it('imports a fully-reported book item, creating author and book', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          { filePath: RIORDAN_PATH, providerIds: { ISBN: '9780241538210' } },
          { title: 'Daughter of the Deep', year: 2021 },
        ),
      ],
    });
    const summary = await runBooksImport(store);

    expect(store.state.authors).toEqual([{ id: 'author-1', name: 'Rick Riordan' }]);
    expect(store.state.books).toEqual([
      { id: 'book-1', authorId: 'author-1', title: 'Daughter of the Deep', year: 2021 },
    ]);
    expect(store.state.writes).toEqual([
      {
        bookId: 'book-1',
        mediaItemId: 'mi-1',
        filePath: RIORDAN_PATH,
        format: 'epub',
        quality: { format: 'epub', gradedFrom: 'filename' },
        isbn10: null,
        isbn13: '9780241538210',
      },
    ]);
    expect(summary).toEqual({
      itemsScanned: 1,
      authorsCreated: 1,
      authorsMatched: 0,
      booksCreated: 1,
      booksMatched: 0,
      editionsWritten: 1,
      editionsGraded: 1,
      booksYearFromPath: 0,
      booksPruned: 0,
      editionShellsRemoved: 0,
      unparsed: [],
      parseSuccessRate: 1,
    });
  });

  it('creates the author once and matches it across items in one run', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          { filePath: '/books/Rick Riordan/The Lost Hero/Rick Riordan - The Lost Hero.epub' },
          { title: 'The Lost Hero' },
        ),
        item(
          'mi-2',
          {
            filePath:
              '/books/Rick Riordan/The Son of Neptune/Rick Riordan - The Son of Neptune.epub',
          },
          { title: 'The Son of Neptune' },
        ),
      ],
    });
    const summary = await runBooksImport(store);

    expect(store.state.authors).toHaveLength(1);
    expect(store.state.books.map((book) => book.title)).toEqual([
      'The Lost Hero',
      'The Son of Neptune',
    ]);
    expect(summary.authorsCreated).toBe(1);
    expect(summary.authorsMatched).toBe(1);
    expect(summary.booksCreated).toBe(2);
    expect(summary.booksMatched).toBe(0);
    expect(summary.parseSuccessRate).toBe(1);
  });

  it('recovers the author from the directory and backfills the year from the path', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          { filePath: '/books/Some Author/The Dune (1965)/The Dune.epub' },
          { title: 'The Dune' },
        ),
      ],
    });
    const summary = await runBooksImport(store);

    expect(store.state.authors).toEqual([{ id: 'author-1', name: 'Some Author' }]);
    expect(store.state.books).toEqual([
      { id: 'book-1', authorId: 'author-1', title: 'The Dune', year: 1965 },
    ]);
    expect(summary.booksCreated).toBe(1);
    expect(summary.booksYearFromPath).toBe(1);
  });

  it('prefers the server year over the path year', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          { filePath: '/books/Some Author/The Dune (1965)/Some Author - The Dune.epub' },
          { title: 'The Dune', year: 2005 },
        ),
      ],
    });
    const summary = await runBooksImport(store);

    expect(store.state.books[0]?.year).toBe(2005);
    expect(summary.booksYearFromPath).toBe(0);
  });

  it('reports ambiguous_title when a same-title tie survives the year', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          { filePath: '/books/Some Author/The Dune/Some Author - The Dune.epub' },
          { title: 'The Dune' },
        ),
      ],
      authors: [{ id: 'author-1', name: 'Some Author' }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'The Dune', year: null },
        { id: 'book-2', authorId: 'author-1', title: 'The Dune', year: null },
      ],
    });
    const summary = await runBooksImport(store);

    expect(store.state.writes).toEqual([]);
    expect(store.state.books).toHaveLength(2);
    expect(summary).toEqual({
      itemsScanned: 1,
      authorsCreated: 0,
      authorsMatched: 1,
      booksCreated: 0,
      booksMatched: 0,
      editionsWritten: 0,
      editionsGraded: 0,
      booksYearFromPath: 0,
      booksPruned: 0,
      editionShellsRemoved: 0,
      unparsed: [{ itemId: 'mi-1', reason: 'ambiguous_title' }],
      parseSuccessRate: 0,
    });
  });

  it('breaks a title tie with the known year', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          { filePath: '/books/Some Author/The Dune/Some Author - The Dune.epub' },
          { title: 'The Dune', year: 2005 },
        ),
      ],
      authors: [{ id: 'author-1', name: 'Some Author' }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'The Dune', year: 2005 },
        { id: 'book-2', authorId: 'author-1', title: 'The Dune', year: 2010 },
      ],
    });
    const summary = await runBooksImport(store);

    expect(store.state.writes).toHaveLength(1);
    expect(store.state.writes[0]?.bookId).toBe('book-1');
    expect(summary.booksMatched).toBe(1);
    expect(summary.booksCreated).toBe(0);
  });

  it('reports no_author when neither the filename nor the directories carry one', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/books/loose-file.epub' })],
    });
    const summary = await runBooksImport(store);

    expect(store.state.writes).toEqual([]);
    expect(summary.unparsed).toEqual([{ itemId: 'mi-1', reason: 'no_author' }]);
    expect(summary.parseSuccessRate).toBe(0);
  });

  it('reports no_file for items without a path', async () => {
    const store = fakeStore({
      items: [item('mi-1', null), item('mi-2', {})],
    });
    const summary = await runBooksImport(store);

    expect(summary.itemsScanned).toBe(2);
    expect(summary.unparsed).toEqual([
      { itemId: 'mi-1', reason: 'no_file' },
      { itemId: 'mi-2', reason: 'no_file' },
    ]);
    expect(summary.parseSuccessRate).toBe(0);
  });

  it('computes a fractional parseSuccessRate', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/books/Rick Riordan/The Lost Hero/Rick Riordan - The Lost Hero.epub' }),
        item('mi-2', { filePath: '/books/loose-file.epub' }),
      ],
    });
    const summary = await runBooksImport(store);

    expect(summary.itemsScanned).toBe(2);
    expect(summary.parseSuccessRate).toBe(0.5);
  });

  it('ignores series and rating fields the schema has no slot for', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          {
            filePath:
              '/books/Rick Riordan/The Lightning Thief/Rick Riordan - The Lightning Thief.epub',
            providerIds: { ISBN: '9780141381480' },
            seriesTitle: 'Percy Jackson and the Olympians',
            episodeNumber: 1,
            communityRating: 8,
          },
          { title: 'Percy Jackson and the Olympians: the lightning thief', year: 2005 },
        ),
      ],
    });
    const summary = await runBooksImport(store);

    // The server title wins verbatim; no series data leaks into rows.
    expect(store.state.books[0]?.title).toBe(
      'Percy Jackson and the Olympians: the lightning thief',
    );
    expect(store.state.writes).toHaveLength(1);
    expect(summary.parseSuccessRate).toBe(1);
  });

  it('passes a DEL-byte title through byte-safe (real-library quirk)', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          {
            filePath: `/books/Rick Riordan/The Tyrant\u007Fs Tomb/Rick Riordan - The Tyrant\u007Fs Tomb.epub`,
            providerIds: { ISBN: '9780141364063' },
          },
          { title: 'The Tyrant\u007Fs Tomb', year: 2019 },
        ),
      ],
    });
    const summary = await runBooksImport(store);

    expect(store.state.books[0]?.title).toBe('The Tyrant\u007Fs Tomb');
    expect(summary.unparsed).toEqual([]);
  });

  it('yields a null parseSuccessRate for an empty library', async () => {
    const summary = await runBooksImport(fakeStore());

    expect(summary).toEqual({
      itemsScanned: 0,
      authorsCreated: 0,
      authorsMatched: 0,
      booksCreated: 0,
      booksMatched: 0,
      editionsWritten: 0,
      editionsGraded: 0,
      booksYearFromPath: 0,
      booksPruned: 0,
      editionShellsRemoved: 0,
      unparsed: [],
      parseSuccessRate: null,
    });
  });
});

describe('runBooksImport — provider ISBN', () => {
  it('attributes through the ISBN when exactly one tracked book carries it', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-2',
          {
            filePath:
              '/books/Rick Riordan/The Lost Hero (reissue)/Rick Riordan - The Lost Hero.epub',
            providerIds: { ISBN: '9780439655484' },
          },
          // A title variant the name path would NOT match — only the ISBN
          // can attribute this item, and it must.
          { title: 'The Lost Hero (reissue)' },
        ),
      ],
      authors: [{ id: 'author-1', name: 'Rick Riordan' }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'The Lost Hero', year: 2006 }],
      editions: [
        {
          id: 'edition-1',
          bookId: 'book-1',
          mediaItemId: 'mi-old',
          filePath: '/books/Rick Riordan/The Lost Hero/Rick Riordan - The Lost Hero.epub',
          format: 'epub',
          // Tracked before #45 graded imports — null until a re-import or
          // regrade refreshes it.
          quality: null,
          isbn10: null,
          isbn13: '9780439655484',
        },
      ],
    });
    const summary = await runBooksImport(store);

    // The ISBN path short-circuits author and title lookups entirely.
    expect(store.findAuthorByName).not.toHaveBeenCalled();
    expect(store.findBooksByTitle).not.toHaveBeenCalled();
    expect(store.state.books).toHaveLength(1);
    expect(store.state.writes).toEqual([
      {
        bookId: 'book-1',
        mediaItemId: 'mi-2',
        filePath: '/books/Rick Riordan/The Lost Hero (reissue)/Rick Riordan - The Lost Hero.epub',
        format: 'epub',
        quality: { format: 'epub', gradedFrom: 'filename' },
        isbn10: null,
        isbn13: '9780439655484',
      },
    ]);
    expect(summary.booksMatched).toBe(1);
    expect(summary.booksCreated).toBe(0);
    expect(summary.authorsMatched).toBe(0);
  });

  it('normalizes a hyphenated ISBN-13 into the tracked column', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          {
            filePath: '/books/Rick Riordan/The Lightning Thief/Rick Riordan - The Lightning Thief.epub',
            providerIds: { ISBN: '978-0-14-138148-0' },
          },
          { title: 'The Lightning Thief' },
        ),
      ],
    });
    await runBooksImport(store);

    expect(store.state.writes[0]?.isbn13).toBe('9780141381480');
    expect(store.state.writes[0]?.isbn10).toBeNull();
  });

  it('records a bare ISBN-10 in the isbn10 column (real-library shape)', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          {
            filePath:
              '/books/Rick Riordan/Percy Jackson and the Sea of Monsters/Rick Riordan - Percy Jackson and the Sea of Monsters.epub',
            providerIds: { ISBN: '1423103343' },
          },
          { title: 'Percy Jackson 2 - The Sea of Monsters', year: 2010 },
        ),
      ],
    });
    await runBooksImport(store);

    expect(store.state.writes[0]?.isbn10).toBe('1423103343');
    expect(store.state.writes[0]?.isbn13).toBeNull();
  });

  it('uppercases an ISBN-10 X check digit', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/books/Some Author/A Book/Some Author - A Book.epub',
          providerIds: { ISBN: '080442957x' },
        }),
      ],
    });
    await runBooksImport(store);

    expect(store.state.writes[0]?.isbn10).toBe('080442957X');
  });

  it('never stores a malformed ISBN — the item still attributes by name', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/books/Some Author/A Book/Some Author - A Book.epub',
          providerIds: { ISBN: 'not-an-isbn' },
        }),
        item('mi-2', {
          filePath: '/books/Some Author/B Book/Some Author - B Book.epub',
          providerIds: { ISBN: '12345' },
        }, { title: 'B Title' }),
      ],
    });
    const summary = await runBooksImport(store);

    expect(store.state.writes).toHaveLength(2);
    for (const write of store.state.writes) {
      expect(write.isbn10).toBeNull();
      expect(write.isbn13).toBeNull();
    }
    expect(summary.booksCreated).toBe(2);
  });

  it('falls through to the name path when the ISBN is tied across books', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/books/Some Author/A Book/Some Author - A Book.epub',
          providerIds: { ISBN: '9781423160922' },
        }),
      ],
      authors: [{ id: 'author-1', name: 'Some Author' }],
      books: [
        { id: 'book-1', authorId: 'author-1', title: 'Other Book', year: null },
        { id: 'book-2', authorId: 'author-1', title: 'Another Book', year: null },
      ],
      editions: [
        {
          id: 'edition-1',
          bookId: 'book-1',
          mediaItemId: 'mi-x',
          filePath: '/x',
          format: null,
          quality: null,
          isbn10: null,
          isbn13: '9781423160922',
        },
        {
          id: 'edition-2',
          bookId: 'book-2',
          mediaItemId: 'mi-y',
          filePath: '/y',
          format: null,
          quality: null,
          isbn10: null,
          isbn13: '9781423160922',
        },
      ],
    });
    const summary = await runBooksImport(store);

    // The tie never resolves by coin flip: the item attributes by name and
    // creates its own book.
    expect(store.state.books).toHaveLength(3);
    expect(store.state.writes[0]?.bookId).toBe('book-3');
    expect(summary.booksCreated).toBe(1);
    expect(summary.booksMatched).toBe(0);
  });

  it('does not read Amazon ASINs or GoogleBooks ids as ISBNs', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/books/Rick Riordan/The Hammer of Thor/Rick Riordan - The Hammer of Thor.epub',
          providerIds: { Amazon: '1423160924', GoogleBooks: 'MdgKjwEACAAJ' },
        }),
      ],
    });
    await runBooksImport(store);

    expect(store.state.writes[0]?.isbn10).toBeNull();
    expect(store.state.writes[0]?.isbn13).toBeNull();
  });

  it('lets a second item sharing the ISBN match the book the first created', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/books/Rick Riordan/The Hammer of Thor/Rick Riordan - The Hammer of Thor.epub',
          providerIds: { ISBN: '9781423160922' },
        }),
        item('mi-2', {
          filePath:
            '/books/Rick Riordan/The Hammer of Thor (US edition)/Rick Riordan - The Hammer of Thor.epub',
          providerIds: { ISBN: '9781423160922' },
        }),
      ],
    });
    const summary = await runBooksImport(store);

    // Same ISBN = same edition = same book, even under a title variant;
    // the in-run ISBN cache keeps the second item off the create path.
    expect(store.state.books).toHaveLength(1);
    expect(summary.booksCreated).toBe(1);
    expect(summary.booksMatched).toBe(1);
    expect(store.state.writes).toHaveLength(2);
    expect(store.state.writes[1]?.bookId).toBe('book-1');
  });
});

describe('runBooksImport — re-import idempotency', () => {
  it('matches everything a second run created in the first, without duplicates', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          {
            filePath: '/books/Rick Riordan/The Lost Hero/Rick Riordan - The Lost Hero.epub',
            providerIds: { ISBN: '9780439655484' },
          },
          { title: 'The Lost Hero', year: 2006 },
        ),
        item(
          'mi-2',
          {
            filePath:
              '/books/Rick Riordan/The Son of Neptune/Rick Riordan - The Son of Neptune.epub',
            providerIds: {},
          },
          { title: 'The Son of Neptune' },
        ),
        item(
          'mi-3',
          {
            filePath: '/books/Rick Riordan/The Tower of Nero/Rick Riordan - The Tower of Nero.epub',
            providerIds: { ISBN: '9781338612639' },
          },
          { title: 'The Tower of Nero', year: 2020 },
        ),
      ],
    });

    const first = await runBooksImport(store);
    expect(first).toEqual({
      itemsScanned: 3,
      authorsCreated: 1,
      // Nothing is tracked yet, so EVERY item — ISBN-bearing ones too —
      // falls through to the name path on the first run.
      authorsMatched: 2,
      booksCreated: 3,
      booksMatched: 0,
      editionsWritten: 3,
      editionsGraded: 3,
      booksYearFromPath: 0,
      booksPruned: 0,
      editionShellsRemoved: 0,
      unparsed: [],
      parseSuccessRate: 1,
    });

    const second = await runBooksImport(store);
    expect(second).toEqual({
      itemsScanned: 3,
      // Only mi-2 (no ISBN) still walks the name path; the ISBN items
      // short-circuit the author lookup entirely.
      authorsCreated: 0,
      authorsMatched: 1,
      booksCreated: 0,
      // 2 via ISBN + 1 via exact title.
      booksMatched: 3,
      editionsWritten: 3,
      editionsGraded: 3,
      booksYearFromPath: 0,
      booksPruned: 0,
      editionShellsRemoved: 0,
      unparsed: [],
      parseSuccessRate: 1,
    });
    expect(store.state.authors).toHaveLength(1);
    expect(store.state.books).toHaveLength(3);
    expect(store.state.editions).toHaveLength(3);
  });

  it('fills holes, never wipes — a re-sync without providerIds keeps the tracked ISBN', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          {
            filePath: '/books/Rick Riordan/The Lost Hero/Rick Riordan - The Lost Hero.epub',
            providerIds: { ISBN: '9780439655484' },
          },
          { title: 'The Lost Hero' },
        ),
      ],
    });
    await runBooksImport(store);

    // The server stops reporting the ISBN on a later sync.
    const tracked = store.state.items[0];
    expect(tracked?.details).not.toBeNull();
    if (tracked?.details !== null && tracked !== undefined) {
      tracked.details.providerIds = {};
    }
    await runBooksImport(store);

    expect(store.state.editions).toHaveLength(1);
    expect(store.state.editions[0]?.isbn13).toBe('9780439655484');
    expect(store.state.books).toHaveLength(1);
  });
});

describe('runBooksImport — quality grading (#45)', () => {
  it('grades written editions from their file extensions', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/books/Andy Weir/The Martian/Andy Weir - The Martian.epub' }),
        item('mi-2', { filePath: '/books/Andy Weir/The Martian/Andy Weir - The Martian.mobi' }),
      ],
    });
    const summary = await runBooksImport(store);

    expect(summary.editionsWritten).toBe(2);
    expect(summary.editionsGraded).toBe(2);
    expect(store.state.writes.map((write) => write.quality)).toEqual([
      { format: 'epub', gradedFrom: 'filename' },
      { format: 'mobi', gradedFrom: 'filename' },
    ]);
    expect(store.state.editions.map((edition) => edition.quality)).toEqual([
      { format: 'epub', gradedFrom: 'filename' },
      { format: 'mobi', gradedFrom: 'filename' },
    ]);
  });

  it('maps the .azw alias to azw3 while recording the azw format token', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/books/Some Author/A Book/Some Author - A Book.azw' })],
    });
    const summary = await runBooksImport(store);

    expect(store.state.writes[0]?.format).toBe('azw');
    expect(store.state.writes[0]?.quality).toEqual({ format: 'azw3', gradedFrom: 'filename' });
    expect(summary.editionsGraded).toBe(1);
  });

  it('records the fb2 format token but never grades it — outside the vocabulary', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/books/Some Author/A Book/Some Author - A Book.fb2' })],
    });
    const summary = await runBooksImport(store);

    expect(store.state.writes[0]?.format).toBe('fb2');
    expect(store.state.writes[0]?.quality).toBeNull();
    expect(summary.editionsWritten).toBe(1);
    expect(summary.editionsGraded).toBe(0);
  });

  it('never guesses: an unparseable extension still attributes the item', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/books/Rick Riordan/A Book/Rick Riordan - A Book.docx' })],
    });
    const summary = await runBooksImport(store);

    expect(store.state.writes).toHaveLength(1);
    expect(store.state.writes[0]?.format).toBeNull();
    expect(store.state.writes[0]?.quality).toBeNull();
    expect(store.state.editions[0]?.quality).toBeNull();
    expect(summary.unparsed).toEqual([]);
    expect(summary.editionsGraded).toBe(0);
  });

  it('refreshes a stale grade with the path even when the new extension is unparseable', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/books/Some Author/A Book/Some Author - A Book.xyz' })],
      authors: [{ id: 'author-1', name: 'Some Author' }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'A Title', year: null }],
      editions: [
        {
          id: 'edition-1',
          bookId: 'book-1',
          mediaItemId: 'mi-1',
          filePath: '/books/Some Author/A Book/Some Author - A Book.xyz',
          // Stale from a previous .mobi import; the grade mirrors the
          // current path, the fill-never-wipe format token stays.
          format: 'mobi',
          quality: { format: 'mobi', gradedFrom: 'filename' },
          isbn10: null,
          isbn13: null,
        },
      ],
    });
    const summary = await runBooksImport(store);

    expect(store.state.editions).toHaveLength(1);
    expect(store.state.editions[0]?.quality).toBeNull();
    expect(store.state.editions[0]?.format).toBe('mobi');
    expect(summary.editionsGraded).toBe(0);
  });
});

describe('runBooksImport — stale-row reconciliation (#293)', () => {
  it('prunes the old book when a retitle re-links its only edition', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: RIORDAN_PATH }, { title: 'Daughter of the Deep (New Edition)' }),
      ],
      authors: [{ id: 'author-1', name: 'Rick Riordan' }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Daughter of the Deep', year: null }],
      editions: [
        {
          id: 'edition-1',
          bookId: 'book-1',
          mediaItemId: 'mi-1',
          filePath: RIORDAN_PATH,
          format: 'epub',
          quality: null,
          isbn10: null,
          isbn13: null,
        },
      ],
    });
    const summary = await runBooksImport(store);

    expect(summary.booksCreated).toBe(1);
    expect(summary.booksPruned).toBe(1);
    expect(summary.editionShellsRemoved).toBe(0);
    // The old book is gone; the edition now hangs off the new title's book.
    expect(store.state.books.map((book) => book.title)).toEqual([
      'Daughter of the Deep (New Edition)',
    ]);
    expect(store.state.editions).toHaveLength(1);
    expect(store.state.editions[0]?.bookId).toBe('book-2');
  });

  it('keeps the old book when another edition still carries it', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: RIORDAN_PATH }, { title: 'Daughter of the Deep (New Edition)' }),
      ],
      authors: [{ id: 'author-1', name: 'Rick Riordan' }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Daughter of the Deep', year: null }],
      editions: [
        {
          id: 'edition-1',
          bookId: 'book-1',
          mediaItemId: 'mi-1',
          filePath: RIORDAN_PATH,
          format: 'epub',
          quality: null,
          isbn10: null,
          isbn13: null,
        },
        // A second edition of the old book, linked to an item NOT in this
        // run — it keeps the old book alive across the re-link.
        {
          id: 'edition-2',
          bookId: 'book-1',
          mediaItemId: 'mi-2',
          filePath: '/data/media/books/Rick Riordan/Other/Other - Book.epub',
          format: 'epub',
          quality: null,
          isbn10: null,
          isbn13: null,
        },
      ],
    });
    const summary = await runBooksImport(store);

    expect(summary.booksPruned).toBe(0);
    expect(store.state.books.map((book) => book.title)).toEqual([
      'Daughter of the Deep',
      'Daughter of the Deep (New Edition)',
    ]);
    expect(store.state.editions).toHaveLength(2);
  });

  it('removes an edition shell when a linked edition carries its book', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: RIORDAN_PATH }, { title: 'A Book' })],
      authors: [{ id: 'author-1', name: 'Rick Riordan' }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'A Book', year: null }],
      editions: [
        // The corpse of a past sync: the item link went away (FK set-null)
        // but the row kept its book link and file path. This run links a
        // new edition to the same book, so the shell is a duplicate.
        {
          id: 'edition-1',
          bookId: 'book-1',
          mediaItemId: null,
          filePath: '/data/media/books/Rick Riordan/Gone/Rick Riordan - Gone.epub',
          format: 'epub',
          quality: null,
          isbn10: null,
          isbn13: null,
        },
      ],
    });
    const summary = await runBooksImport(store);

    expect(summary.editionShellsRemoved).toBe(1);
    expect(summary.booksPruned).toBe(0);
    expect(store.state.editions).toHaveLength(1);
    expect(store.state.editions[0]?.mediaItemId).toBe('mi-1');
  });

  it('prunes shells before the count gate so a shell-only old book goes too', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: RIORDAN_PATH }, { title: 'Daughter of the Deep (New Edition)' }),
      ],
      authors: [{ id: 'author-1', name: 'Rick Riordan' }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Daughter of the Deep', year: null }],
      editions: [
        {
          id: 'edition-1',
          bookId: 'book-1',
          mediaItemId: 'mi-1',
          filePath: RIORDAN_PATH,
          format: 'epub',
          quality: null,
          isbn10: null,
          isbn13: null,
        },
        // A shell of the same file under the old book: only deleting it
        // BEFORE the count gate lets the emptied book prune correctly.
        {
          id: 'edition-2',
          bookId: 'book-1',
          mediaItemId: null,
          filePath: RIORDAN_PATH,
          format: 'epub',
          quality: null,
          isbn10: null,
          isbn13: null,
        },
      ],
    });
    const summary = await runBooksImport(store);

    expect(summary.editionShellsRemoved).toBe(1);
    expect(summary.booksPruned).toBe(1);
    expect(store.state.books).toHaveLength(1);
    expect(store.state.books[0]?.title).toBe('Daughter of the Deep (New Edition)');
  });

  it('prunes the old book when a re-added item comes back under a new title', async () => {
    const store = fakeStore({
      // Same file, new media item id, new title: no re-link to observe.
      items: [
        item('mi-new', { filePath: RIORDAN_PATH }, { title: 'Daughter of the Deep (New Edition)' }),
      ],
      authors: [{ id: 'author-1', name: 'Rick Riordan' }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Daughter of the Deep', year: null }],
      editions: [
        {
          id: 'edition-1',
          bookId: 'book-1',
          mediaItemId: null,
          filePath: RIORDAN_PATH,
          format: 'epub',
          quality: null,
          isbn10: null,
          isbn13: null,
        },
      ],
    });
    const summary = await runBooksImport(store);

    expect(summary.editionShellsRemoved).toBe(1);
    expect(summary.booksPruned).toBe(1);
    expect(store.state.books.map((book) => book.title)).toEqual([
      'Daughter of the Deep (New Edition)',
    ]);
  });

  it('keeps a shell nothing replaces, so its book does not become wanted', async () => {
    // A removed server (or a file renamed under a new item id) leaves the
    // shell's file path as the only sign that the book is on disk.
    const store = fakeStore({
      items: [item('mi-1', { filePath: RIORDAN_PATH }, { title: 'A Book' })],
      authors: [{ id: 'author-1', name: 'Rick Riordan' }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Gone', year: null }],
      editions: [
        {
          id: 'edition-1',
          bookId: 'book-1',
          mediaItemId: null,
          filePath: '/data/media/books/Rick Riordan/Gone/Rick Riordan - Gone.epub',
          format: 'epub',
          quality: null,
          isbn10: null,
          isbn13: null,
        },
      ],
    });
    const summary = await runBooksImport(store);

    expect(summary.editionShellsRemoved).toBe(0);
    expect(summary.booksPruned).toBe(0);
    expect(store.state.editions.filter((edition) => edition.bookId === 'book-1')).toHaveLength(1);
  });

  it('does not prune a book an edition re-fills later in the run', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: RIORDAN_PATH }, { title: 'Daughter of the Deep (New Edition)' }),
        item('mi-2', { filePath: RIORDAN_PATH }, { title: 'Daughter of the Deep' }),
      ],
      authors: [{ id: 'author-1', name: 'Rick Riordan' }],
      books: [{ id: 'book-1', authorId: 'author-1', title: 'Daughter of the Deep', year: null }],
      editions: [
        {
          id: 'edition-1',
          bookId: 'book-1',
          mediaItemId: 'mi-1',
          filePath: RIORDAN_PATH,
          format: 'epub',
          quality: null,
          isbn10: null,
          isbn13: null,
        },
      ],
    });
    const summary = await runBooksImport(store);

    // mi-1 re-links to a new title's book, but mi-2 attributes back to the
    // old book by title and re-fills it — reconciliation runs after the
    // whole loop, so the count sees mi-2's edition and the book survives.
    expect(summary.booksCreated).toBe(1);
    expect(summary.booksPruned).toBe(0);
    expect(store.state.books).toHaveLength(2);
  });

  it('never touches tracked-but-fileless books (the wanted sweep input)', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: RIORDAN_PATH }, { title: 'A New Book' })],
    });
    const summary = await runBooksImport(store);

    // Nothing seeded: no edition exists to re-link, so the reconciliation
    // has no input and deletes nothing — a book with no editions is the
    // wanted sweep's signal, never this engine's to prune.
    expect(summary.booksPruned).toBe(0);
    expect(summary.editionShellsRemoved).toBe(0);
    expect(store.state.books).toHaveLength(1);
  });
});