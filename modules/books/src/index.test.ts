import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ModuleContext } from '@mediarr/module-api';
import type {
  BookAuthorMetadata,
  BookEditionMetadata,
  BookWorkMetadata,
} from '@mediarr/shared';
import type { BooksMetadataProvider } from './metadata/types.js';
import { BooksMetadataError } from './metadata/types.js';
import type {
  BookAuthorLibraryRow,
  BookEditionCandidateRow,
  BookEditionLibraryRow,
  BookLibraryRow,
  BookQualityProfileRow,
  BooksLibraryStore,
} from './library/store.js';
import { createBooksModule } from './index.js';

// The metadata routes don't touch the module context; a stub satisfies the
// MediarrModule contract for mounting (same posture as the music module).
const stubCtx = {
  db: undefined as never,
  logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  enqueueJob: async () => '',
} as ModuleContext;

function fakeProvider(overrides: Partial<BooksMetadataProvider> = {}): BooksMetadataProvider {
  return {
    searchBooks: vi.fn().mockResolvedValue([]),
    getAuthor: vi.fn().mockResolvedValue(null),
    getWork: vi.fn().mockResolvedValue(null),
    getEdition: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

/**
 * Library-store fake for the wanted route (#45) and the library views
 * (#46) — the books counterpart of the music module's fake: tests feed the
 * rows they need (upgradeCandidates/profiles) or override the reads they
 * assert on directly.
 */
function fakeLibraryStore(
  options: {
    upgradeCandidates?: BookEditionCandidateRow[];
    profiles?: BookQualityProfileRow[];
  } & Partial<BooksLibraryStore> = {},
): BooksLibraryStore {
  return {
    listUpgradeCandidateEditions: vi.fn(async () => options.upgradeCandidates ?? []),
    listQualityProfiles: vi.fn(async () => options.profiles ?? []),
    listAuthors: vi.fn(async () => [] as BookAuthorLibraryRow[]),
    getAuthorWithBooks: vi.fn(async () => null),
    getBookWithEditions: vi.fn(async () => null),
    ...options,
  };
}

function authorRow(overrides: Partial<BookAuthorLibraryRow> = {}): BookAuthorLibraryRow {
  return {
    id: AUTHOR_ID,
    authorKey: AUTHOR_KEY,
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
    id: BOOK_ID,
    authorId: AUTHOR_ID,
    title: 'The Hobbit',
    workKey: WORK_KEY,
    year: 1937,
    monitored: true,
    createdAt: new Date('2026-12-15T00:00:00.000Z'),
    ...overrides,
  };
}

function editionRow(overrides: Partial<BookEditionLibraryRow> = {}): BookEditionLibraryRow {
  return {
    id: EDITION_ID,
    bookId: BOOK_ID,
    editionKey: EDITION_KEY,
    isbn10: '054792822X',
    isbn13: '9780547928227',
    format: 'epub',
    mediaItemId: 'mi-1',
    filePath: '/data/media/books/J.R.R. Tolkien/The Hobbit.epub',
    quality: { format: 'epub', gradedFrom: 'filename' },
    ...overrides,
  };
}

const AUTHOR_KEY = 'OL26320A';
const WORK_KEY = 'OL27482W';
const EDITION_KEY = 'OL33891995M';

// Library-row ids for the #46 route tests — uuid-shaped because the
// routes validate the path params before the store sees them.
const AUTHOR_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const BOOK_ID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const EDITION_ID = 'c3d4e5f6-a7b8-4c9d-0e1f-2a3b4c5d6e7f';

const AUTHOR: BookAuthorMetadata = {
  authorKey: AUTHOR_KEY,
  name: 'J.R.R. Tolkien',
  personalName: 'J. R. R. Tolkien',
  alternateNames: ['John Ronald Reuel Tolkien'],
  birthDate: '3 January 1892',
  deathDate: '2 September 1973',
  works: [{ workKey: WORK_KEY, title: 'The Hobbit', coverImageUrl: null }],
};

const WORK: BookWorkMetadata = {
  workKey: WORK_KEY,
  title: 'The Hobbit',
  firstPublishYear: 1938,
  coverImageUrl: 'https://covers.openlibrary.org/b/id/14627509-L.jpg',
  authors: [{ authorKey: AUTHOR_KEY }],
};

const EDITION: BookEditionMetadata = {
  editionKey: EDITION_KEY,
  title: 'The Hobbit',
  publishDate: '2012',
  publishers: ['Mariner Books'],
  isbn10: ['054792822X'],
  isbn13: ['9780547928227'],
  coverImageUrl: 'https://covers.openlibrary.org/b/id/12003329-L.jpg',
  workKey: WORK_KEY,
  authors: [{ authorKey: AUTHOR_KEY }],
};

const servers: Server[] = [];

async function mount(router: Router): Promise<string> {
  const app = express();
  // The server mounts the module router as-is (under /api/v1/modules/books),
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

let baseUrl: string;

beforeAll(async () => {
  baseUrl = await mount(createBooksModule().createRouter(stubCtx));
});

afterAll(async () => {
  await Promise.all(
    servers.map(
      (server) => new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
});

describe('books module wiring', () => {
  it('exposes the books descriptor', () => {
    const mod = createBooksModule();
    expect(mod.descriptor.id).toBe('books');
    expect(mod.descriptor.name).toBe('Books');
    expect(mod.descriptor.version).toBe('0.1.0');
  });

  it('builds a provider without any configuration — OpenLibrary is anonymous', async () => {
    // The default module has a real client; a route call that fails
    // validation answers 400 before the provider runs, so no network is
    // touched here (the movies module answers 503 in this spot because
    // TMDB requires a key — books has no such path).
    const res = await fetch(`${baseUrl}/metadata/search?q=`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_query' });
  });
});

describe('books metadata routes with a provider', () => {
  it('passes a validated query to searchBooks and returns its hits', async () => {
    const provider = fakeProvider({
      searchBooks: vi.fn().mockResolvedValue([
        {
          workKey: WORK_KEY,
          editionKey: null,
          title: 'The Hobbit',
          authorNames: ['J.R.R. Tolkien'],
          firstPublishYear: 1937,
          coverImageUrl: null,
        },
      ]),
    });
    const url = await mount(createBooksModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/search?q=%20the%20hobbit%20`);
    expect(res.status).toBe(200);
    expect(provider.searchBooks).toHaveBeenCalledWith('the hobbit');
    await expect(res.json()).resolves.toEqual([
      {
        workKey: WORK_KEY,
        editionKey: null,
        title: 'The Hobbit',
        authorNames: ['J.R.R. Tolkien'],
        firstPublishYear: 1937,
        coverImageUrl: null,
      },
    ]);
  });

  it('rejects missing, empty and oversized queries with 400 invalid_query', async () => {
    const provider = fakeProvider();
    const url = await mount(createBooksModule({ metadataProvider: provider }).createRouter(stubCtx));

    for (const q of ['', '   ', `x`.repeat(101)]) {
      const suffix = q === '' ? '' : `?q=${encodeURIComponent(q)}`;
      const res = await fetch(`${url}/metadata/search${suffix}`);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_query' });
    }
    expect(provider.searchBooks).not.toHaveBeenCalled();
  });

  it('returns author details for a validated OLID', async () => {
    const provider = fakeProvider({ getAuthor: vi.fn().mockResolvedValue(AUTHOR) });
    const url = await mount(createBooksModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/author/${AUTHOR_KEY}`);
    expect(res.status).toBe(200);
    expect(provider.getAuthor).toHaveBeenCalledWith(AUTHOR_KEY);
    await expect(res.json()).resolves.toEqual(AUTHOR);
  });

  it('maps a missing author to 404 not_found', async () => {
    const provider = fakeProvider({ getAuthor: vi.fn().mockResolvedValue(null) });
    const url = await mount(createBooksModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/author/${AUTHOR_KEY}`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects wrong-type or malformed author keys with 400 invalid_author_key', async () => {
    const provider = fakeProvider();
    const url = await mount(createBooksModule({ metadataProvider: provider }).createRouter(stubCtx));

    // Work/edition keys are not author keys; the suffix must match.
    for (const key of ['abc', WORK_KEY, EDITION_KEY, 'OL26320X', 'ol26320a']) {
      const res = await fetch(`${url}/metadata/author/${key}`);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_author_key' });
    }
    expect(provider.getAuthor).not.toHaveBeenCalled();
  });

  it('returns work details for a validated OLID', async () => {
    const provider = fakeProvider({ getWork: vi.fn().mockResolvedValue(WORK) });
    const url = await mount(createBooksModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/work/${WORK_KEY}`);
    expect(res.status).toBe(200);
    expect(provider.getWork).toHaveBeenCalledWith(WORK_KEY);
    await expect(res.json()).resolves.toEqual(WORK);
  });

  it('maps a missing work to 404 not_found', async () => {
    const provider = fakeProvider({ getWork: vi.fn().mockResolvedValue(null) });
    const url = await mount(createBooksModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/work/${WORK_KEY}`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects wrong-type or malformed work keys with 400 invalid_work_key', async () => {
    const provider = fakeProvider();
    const url = await mount(createBooksModule({ metadataProvider: provider }).createRouter(stubCtx));

    for (const key of ['abc', AUTHOR_KEY, EDITION_KEY, 'OL2748', 'OL2748X']) {
      const res = await fetch(`${url}/metadata/work/${key}`);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_work_key' });
    }
    expect(provider.getWork).not.toHaveBeenCalled();
  });

  it('returns edition details for a validated OLID', async () => {
    const provider = fakeProvider({ getEdition: vi.fn().mockResolvedValue(EDITION) });
    const url = await mount(createBooksModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/edition/${EDITION_KEY}`);
    expect(res.status).toBe(200);
    expect(provider.getEdition).toHaveBeenCalledWith(EDITION_KEY);
    await expect(res.json()).resolves.toEqual(EDITION);
  });

  it('maps a missing edition to 404 not_found', async () => {
    const provider = fakeProvider({ getEdition: vi.fn().mockResolvedValue(null) });
    const url = await mount(createBooksModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/edition/${EDITION_KEY}`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects wrong-type or malformed edition keys with 400 invalid_edition_key', async () => {
    const provider = fakeProvider();
    const url = await mount(createBooksModule({ metadataProvider: provider }).createRouter(stubCtx));

    for (const key of ['abc', AUTHOR_KEY, WORK_KEY, 'OL33891995X']) {
      const res = await fetch(`${url}/metadata/edition/${key}`);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_edition_key' });
    }
    expect(provider.getEdition).not.toHaveBeenCalled();
  });

  it('maps provider failures to their status codes', async () => {
    for (const [reason, status] of [
      ['not_found', 404],
      ['rate_limited', 429],
      ['upstream', 502],
      ['timeout', 502],
      ['unreachable', 502],
      ['invalid_response', 502],
    ] as const) {
      const provider = fakeProvider({
        getWork: vi.fn().mockRejectedValue(new BooksMetadataError(reason)),
      });
      const url = await mount(createBooksModule({ metadataProvider: provider }).createRouter(stubCtx));

      const res = await fetch(`${url}/metadata/work/${WORK_KEY}`);
      expect(res.status).toBe(status);
      await expect(res.json()).resolves.toEqual({ error: reason });
    }
  });

  it('propagates unknown errors to the app-level handler', async () => {
    const provider = fakeProvider({
      getWork: vi.fn().mockRejectedValue(new Error('boom')),
    });
    const url = await mount(createBooksModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/work/${WORK_KEY}`);
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: 'internal_error' });
  });
});

describe('GET /wanted (issue #45)', () => {
  it('answers with the selected upgrade candidates as edition DTOs', async () => {
    const store = fakeLibraryStore({
      upgradeCandidates: [
        {
          id: 'edition-1',
          bookId: 'book-1',
          editionKey: null,
          isbn10: null,
          isbn13: null,
          format: 'mobi',
          mediaItemId: 'mi-1',
          filePath: '/data/media/books/Andy Weir/Andy Weir - The Martian.mobi',
          quality: { format: 'mobi', gradedFrom: 'filename' },
          authorQualityProfileId: null,
          // Hierarchy context (#46): the rows render author/book names.
          authorName: 'Andy Weir',
          bookTitle: 'The Martian',
        },
      ],
      profiles: [
        {
          id: 'qp-1',
          name: 'Any',
          isDefault: true,
          qualities: [{ format: 'epub' }],
          upgradeAllowed: true,
          createdAt: new Date('2026-12-15T00:00:00.000Z'),
        },
      ],
    });
    const url = await mount(
      createBooksModule({
        metadataProvider: fakeProvider(),
        libraryStore: store,
      }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/wanted`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      upgradeCandidates: [
        {
          id: 'edition-1',
          bookId: 'book-1',
          editionKey: null,
          isbn10: null,
          isbn13: null,
          format: 'mobi',
          mediaItemId: 'mi-1',
          filePath: '/data/media/books/Andy Weir/Andy Weir - The Martian.mobi',
          quality: { format: 'mobi', gradedFrom: 'filename' },
          authorName: 'Andy Weir',
          bookTitle: 'The Martian',
        },
      ],
    });
  });

  it('answers with an empty list when nothing is below the cutoff', async () => {
    const url = await mount(
      createBooksModule({
        metadataProvider: fakeProvider(),
        libraryStore: fakeLibraryStore(),
      }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/wanted`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ upgradeCandidates: [] });
  });
});

describe('GET /library (issue #46)', () => {
  it('answers with the author grid as DTOs', async () => {
    const store = fakeLibraryStore({ listAuthors: vi.fn(async () => [authorRow()]) });
    const url = await mount(
      createBooksModule({ metadataProvider: fakeProvider(), libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/library`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      authors: [
        {
          id: AUTHOR_ID,
          authorKey: AUTHOR_KEY,
          name: 'J.R.R. Tolkien',
          sortName: null,
          monitored: true,
          path: null,
          qualityProfileId: null,
          createdAt: '2026-12-15T00:00:00.000Z',
        },
      ],
    });
  });

  it('answers with an empty list when no authors are tracked', async () => {
    const url = await mount(
      createBooksModule({ metadataProvider: fakeProvider(), libraryStore: fakeLibraryStore() }).createRouter(
        stubCtx,
      ),
    );

    const res = await fetch(`${url}/library`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ authors: [] });
  });
});

describe('GET /library/:authorId (issue #46)', () => {
  it('answers with the author and its books', async () => {
    const store = fakeLibraryStore({
      getAuthorWithBooks: vi.fn(async () => ({ author: authorRow(), books: [bookRow()] })),
    });
    const url = await mount(
      createBooksModule({ metadataProvider: fakeProvider(), libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/library/${AUTHOR_ID}`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      author: {
        id: AUTHOR_ID,
        authorKey: AUTHOR_KEY,
        name: 'J.R.R. Tolkien',
        sortName: null,
        monitored: true,
        path: null,
        qualityProfileId: null,
        createdAt: '2026-12-15T00:00:00.000Z',
      },
      books: [
        {
          id: BOOK_ID,
          authorId: AUTHOR_ID,
          title: 'The Hobbit',
          workKey: WORK_KEY,
          year: 1937,
          monitored: true,
          createdAt: '2026-12-15T00:00:00.000Z',
        },
      ],
    });
    expect(store.getAuthorWithBooks).toHaveBeenCalledWith(AUTHOR_ID);
  });

  it('answers 404 not_found for an absent author', async () => {
    const url = await mount(
      createBooksModule({ metadataProvider: fakeProvider(), libraryStore: fakeLibraryStore() }).createRouter(
        stubCtx,
      ),
    );

    const res = await fetch(`${url}/library/${AUTHOR_ID}`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects a non-uuid author id with 400 invalid_author_id', async () => {
    const store = fakeLibraryStore();
    const url = await mount(
      createBooksModule({ metadataProvider: fakeProvider(), libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/library/not-a-uuid`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_author_id' });
    expect(store.getAuthorWithBooks).not.toHaveBeenCalled();
  });
});

describe('GET /books/:bookId (issue #46)', () => {
  it('answers with the book and its editions, serializing the quality slot', async () => {
    const store = fakeLibraryStore({
      getBookWithEditions: vi.fn(async () => ({
        book: bookRow(),
        editions: [editionRow(), editionRow({ id: 'edition-2', quality: 'garbage' })],
      })),
    });
    const url = await mount(
      createBooksModule({ metadataProvider: fakeProvider(), libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/books/${BOOK_ID}`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      book: {
        id: BOOK_ID,
        authorId: AUTHOR_ID,
        title: 'The Hobbit',
        workKey: WORK_KEY,
        year: 1937,
        monitored: true,
        createdAt: '2026-12-15T00:00:00.000Z',
      },
      editions: [
        {
          id: EDITION_ID,
          bookId: BOOK_ID,
          editionKey: EDITION_KEY,
          isbn10: '054792822X',
          isbn13: '9780547928227',
          format: 'epub',
          mediaItemId: 'mi-1',
          filePath: '/data/media/books/J.R.R. Tolkien/The Hobbit.epub',
          quality: { format: 'epub', gradedFrom: 'filename' },
        },
        {
          id: 'edition-2',
          bookId: BOOK_ID,
          editionKey: EDITION_KEY,
          isbn10: '054792822X',
          isbn13: '9780547928227',
          format: 'epub',
          mediaItemId: 'mi-1',
          filePath: '/data/media/books/J.R.R. Tolkien/The Hobbit.epub',
          // The unvalidatable jsonb slot renders as ungraded, never garbage.
          quality: null,
        },
      ],
    });
    expect(store.getBookWithEditions).toHaveBeenCalledWith(BOOK_ID);
  });

  it('answers 404 not_found for an absent book', async () => {
    const url = await mount(
      createBooksModule({ metadataProvider: fakeProvider(), libraryStore: fakeLibraryStore() }).createRouter(
        stubCtx,
      ),
    );

    const res = await fetch(`${url}/books/${BOOK_ID}`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects a non-uuid book id with 400 invalid_book_id', async () => {
    const store = fakeLibraryStore();
    const url = await mount(
      createBooksModule({ metadataProvider: fakeProvider(), libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/books/not-a-uuid`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_book_id' });
    expect(store.getBookWithEditions).not.toHaveBeenCalled();
  });
});

describe('books release search (issue #46)', () => {
  function ctxWithIndexerSearch(search: { search: (query: { query: string; mediaType: string; limit?: number }) => Promise<unknown> }): ModuleContext {
    return { ...stubCtx, indexerSearch: search } as ModuleContext;
  }

  it('answers 503 indexer_search_unavailable without the capability wired', async () => {
    const url = await mount(createBooksModule().createRouter(stubCtx));

    const res = await fetch(`${url}/releases/search?q=the hobbit`);
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: 'indexer_search_unavailable' });
  });

  it('routes the query at mediaType "books" and passes the response through', async () => {
    const search = vi.fn().mockResolvedValue({ results: [], errors: [] });
    const url = await mount(
      createBooksModule().createRouter(ctxWithIndexerSearch({ search })),
    );

    const res = await fetch(`${url}/releases/search?q=%20the%20hobbit%20&limit=25`);
    expect(res.status).toBe(200);
    expect(search).toHaveBeenCalledWith({
      query: 'the hobbit',
      mediaType: 'books',
      limit: 25,
    });
    await expect(res.json()).resolves.toEqual({ results: [], errors: [] });
  });

  it('rejects missing, empty and oversized queries with 400 invalid_query', async () => {
    const search = vi.fn().mockResolvedValue({ results: [], errors: [] });
    const url = await mount(
      createBooksModule().createRouter(ctxWithIndexerSearch({ search })),
    );

    for (const q of ['', '   ', `x`.repeat(201)]) {
      const res = await fetch(`${url}/releases/search?q=${encodeURIComponent(q)}`);
      expect(res.status, JSON.stringify(q)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_query' });
    }
    const missing = await fetch(`${url}/releases/search`);
    expect(missing.status).toBe(400);
    expect(search).not.toHaveBeenCalled();
  });
});