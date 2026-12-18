import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { MediarrModule, ModuleContext } from '@mediarr/module-api';
import {
  BOOK_BOOK_DETAIL_DTO,
  BOOK_LIBRARY_DETAIL_DTO,
  BOOK_LIBRARY_LIST_RESPONSE_DTO,
  BOOK_WANTED_RESPONSE_DTO,
  ERROR_RESPONSE,
} from '@mediarr/shared';
import { createOpenLibraryClient } from './metadata/openlibrary.js';
import {
  BooksMetadataError,
  type BooksMetadataErrorReason,
  type BooksMetadataProvider,
} from './metadata/types.js';
import {
  createBooksLibraryStore,
  toBookAuthorDto,
  toBookDto,
  toBookEditionDto,
  toBookWantedEditionDto,
  type BooksLibraryStore,
} from './library/store.js';
import { selectBookUpgradeCandidates } from './quality/wanted.js';

export { createOpenLibraryClient } from './metadata/openlibrary.js';
export type {
  OpenLibraryClientOptions,
  OpenLibraryFetch,
  OpenLibraryFetchResponse,
} from './metadata/openlibrary.js';
export { BooksMetadataError } from './metadata/types.js';
export type { BooksMetadataProvider } from './metadata/types.js';
export {
  runBooksImport,
  type BooksImportSummary,
  type BooksUnparsedReason,
} from './import/engine.js';
export {
  createBooksImportStore,
  type BookAuthorRow,
  type BookEditionWrite,
  type BookRefByIsbn,
  type BookRow,
  type BooksImportItemRow,
  type BooksImportStore,
} from './import/store.js';
export {
  parseBookFormat,
  parseBookPath,
  parseBookQuality,
  type BookPathParse,
} from './import/filename.js';
export { isUpgrade, meetsProfile, qualityRank } from './quality/grade.js';
export { runBookRegrade, type BookRegradeSummary } from './quality/regrade.js';
export {
  createBookRegradeStore,
  type BookRegradeRow,
  type BookRegradeStore,
} from './quality/regrade-store.js';
export { selectBookUpgradeCandidates } from './quality/wanted.js';
export {
  createBooksLibraryStore,
  parseBookFileQualityOrNull,
  toBookAuthorDto,
  toBookDto,
  toBookEditionDto,
  toBookWantedEditionDto,
  type BookAuthorLibraryRow,
  type BookEditionCandidateRow,
  type BookEditionLibraryRow,
  type BookLibraryRow,
  type BookQualityProfileRow,
  type BooksLibraryStore,
} from './library/store.js';
export { renderBookEditionFileName, type BookNamingInput } from './naming/format.js';

export interface BooksModuleOptions {
  /** Test seam: use this provider instead of building the real OpenLibrary client. */
  metadataProvider?: BooksMetadataProvider;
  /** Test seam: use this store instead of querying ctx.db (issue #45). */
  libraryStore?: BooksLibraryStore;
}

// Provider failures are upstream problems, not client errors — except a
// missing entity (404) and rate-limit pressure (429), which the caller can
// act on. There is no `unauthorized` code: OpenLibrary is anonymous.
const STATUS_BY_REASON: Record<BooksMetadataErrorReason, number> = {
  not_found: 404,
  rate_limited: 429,
  upstream: 502,
  timeout: 502,
  unreachable: 502,
  invalid_response: 502,
};

// Matches the music module's search bounds (issue #39/#34).
const SEARCH_QUERY_SCHEMA = z.string().trim().min(1).max(100);
// OpenLibrary keys are OLIDs ("OL26320A"), not UUIDs — the suffix letter
// identifies the entity type (A=author, W=work, M=edition), so each route
// guards its own kind and the client re-guards before any request leaves.
const AUTHOR_KEY_SCHEMA = z.string().regex(/^OL\d+A$/);
const WORK_KEY_SCHEMA = z.string().regex(/^OL\d+W$/);
const EDITION_KEY_SCHEMA = z.string().regex(/^OL\d+M$/);
// Library-row ids are uuids — the same guard the music module puts on its
// artist/album ids (#42).
const BOOK_ID_SCHEMA = z.string().uuid();
// Matches the shared INDEXER_SEARCH_REQUEST bounds (issue #78), same as
// the TV, movies and music release-search routes (#78/#38/#42).
const RELEASE_SEARCH_SCHEMA = z.object({
  query: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().positive().max(100).optional(),
});

/**
 * Creates the Books module (M7). Slice B (issue #43) lands the metadata
 * routes — book search (title/ISBN), author/work/edition lookups and
 * OpenLibrary cover art; slice D (issue #45) lands the quality grading
 * and the wanted list; slice E (issue #46) lands the library grid/detail
 * reads and the release-search route. OpenLibrary is anonymous, so the
 * provider is always built and there is no provider_not_configured path;
 * passing `metadataProvider` lets tests inject a fake without touching the
 * network — same seam as the TV, movies and music modules.
 */
export function createBooksModule(options: BooksModuleOptions = {}): MediarrModule {
  const provider: BooksMetadataProvider =
    options.metadataProvider ?? createOpenLibraryClient();

  function respondError(res: Response, reason: BooksMetadataErrorReason): void {
    // eslint-disable-next-line security/detect-object-injection -- reason is a BooksMetadataErrorReason union member, never user input
    res.status(STATUS_BY_REASON[reason]).json(ERROR_RESPONSE.parse({ error: reason }));
  }

  async function run(res: Response, work: (p: BooksMetadataProvider) => Promise<unknown>): Promise<void> {
    try {
      res.json(await work(provider));
    } catch (error) {
      if (error instanceof BooksMetadataError) {
        respondError(res, error.reason);
        return;
      }
      // Unknown failures propagate to the server's error handler, which
      // logs and answers a static internal_error.
      throw error;
    }
  }

  function badRequest(res: Response, error: string): void {
    res.status(400).json(ERROR_RESPONSE.parse({ error }));
  }

  return {
    descriptor: {
      id: 'books',
      name: 'Books',
      version: '0.1.0',
      description:
        'Books library tracking — the Readarr-equivalent module. OpenLibrary metadata lands in M7 (#43); library, quality and UI views follow across the milestone.',
    },
    createRouter(ctx: ModuleContext): Router {
      const router = Router();
      // The library read surface (#45): the wanted list grades against
      // author-level profiles. Tests inject a fake store through options;
      // production builds one over the request's db (the module context).
      const library = options.libraryStore ?? createBooksLibraryStore(ctx.db);

      // Wanted list (issue #45): editions whose stored grade ranks below
      // their author's effective profile cutoff. Pure selection over store
      // rows; the rows carry the author/book context (#46) so the UI can
      // render them — the music wanted route's additive superset path (#42).
      router.get('/wanted', async (_req: Request, res: Response) => {
        const [editions, profiles] = await Promise.all([
          library.listUpgradeCandidateEditions(),
          library.listQualityProfiles(),
        ]);
        res.json(
          BOOK_WANTED_RESPONSE_DTO.parse({
            upgradeCandidates: selectBookUpgradeCandidates(editions, profiles).map(
              toBookWantedEditionDto,
            ),
          }),
        );
      });

      // Library views (issue #46): the author grid and the author/book
      // detail reads the Books page consumes — user-scoped like the other
      // library reads; the mutations (monitored toggles) are admin-only
      // under /api/v1/books.
      router.get('/library', async (_req: Request, res: Response) => {
        const authors = await library.listAuthors();
        res.json(BOOK_LIBRARY_LIST_RESPONSE_DTO.parse({ authors: authors.map(toBookAuthorDto) }));
      });

      router.get('/library/:authorId', async (req: Request, res: Response) => {
        const parsed = BOOK_ID_SCHEMA.safeParse(req.params.authorId);
        if (!parsed.success) {
          badRequest(res, 'invalid_author_id');
          return;
        }
        const detail = await library.getAuthorWithBooks(parsed.data);
        if (detail === null) {
          res.status(404).json(ERROR_RESPONSE.parse({ error: 'not_found' }));
          return;
        }
        res.json(
          BOOK_LIBRARY_DETAIL_DTO.parse({
            author: toBookAuthorDto(detail.author),
            books: detail.books.map(toBookDto),
          }),
        );
      });

      router.get('/books/:bookId', async (req: Request, res: Response) => {
        const parsed = BOOK_ID_SCHEMA.safeParse(req.params.bookId);
        if (!parsed.success) {
          badRequest(res, 'invalid_book_id');
          return;
        }
        const detail = await library.getBookWithEditions(parsed.data);
        if (detail === null) {
          res.status(404).json(ERROR_RESPONSE.parse({ error: 'not_found' }));
          return;
        }
        res.json(
          BOOK_BOOK_DETAIL_DTO.parse({
            book: toBookDto(detail.book),
            editions: detail.editions.map(toBookEditionDto),
          }),
        );
      });

      // Release search through the indexer search service (issue #78): the
      // books module routes it at mediaType 'books' — the shared category
      // map (#46) decides which indexer categories contribute. Like the TV,
      // movies and music routes, any signed-in user may query it; without
      // the capability wired the route answers 503. Grabbing lives with M10
      // (#176).
      router.get('/releases/search', async (req: Request, res: Response) => {
        const indexerSearch = ctx.indexerSearch;
        if (!indexerSearch) {
          res.status(503).json(ERROR_RESPONSE.parse({ error: 'indexer_search_unavailable' }));
          return;
        }
        const parsed = RELEASE_SEARCH_SCHEMA.safeParse({
          query: req.query.q,
          limit: req.query.limit,
        });
        if (!parsed.success) {
          badRequest(res, 'invalid_query');
          return;
        }
        res.json(
          await indexerSearch.search({
            query: parsed.data.query,
            mediaType: 'books',
            limit: parsed.data.limit,
          }),
        );
      });

      // Book search — the library's entry point (issue #43). Any signed-in
      // user may query it, mirroring the movies and music search routes.
      // Title and ISBN-shaped queries both work; ASINs answer an empty
      // result (OpenLibrary indexes none — documented on #43).
      router.get('/metadata/search', async (req: Request, res: Response) => {
        const parsed = SEARCH_QUERY_SCHEMA.safeParse(req.query.q);
        if (!parsed.success) {
          badRequest(res, 'invalid_query');
          return;
        }
        await run(res, (p) => p.searchBooks(parsed.data));
      });

      router.get('/metadata/author/:authorKey', async (req: Request, res: Response) => {
        const parsed = AUTHOR_KEY_SCHEMA.safeParse(req.params.authorKey);
        if (!parsed.success) {
          badRequest(res, 'invalid_author_key');
          return;
        }
        await run(res, async (p) => {
          const author = await p.getAuthor(parsed.data);
          if (author === null) {
            throw new BooksMetadataError('not_found');
          }
          return author;
        });
      });

      // Work-level detail: the title, cover and author keys that group an
      // book's editions (issue #43).
      router.get('/metadata/work/:workKey', async (req: Request, res: Response) => {
        const parsed = WORK_KEY_SCHEMA.safeParse(req.params.workKey);
        if (!parsed.success) {
          badRequest(res, 'invalid_work_key');
          return;
        }
        await run(res, async (p) => {
          const work = await p.getWork(parsed.data);
          if (work === null) {
            throw new BooksMetadataError('not_found');
          }
          return work;
        });
      });

      // Edition (ISBN-level) detail with the publish data #175's import
      // attributes by — ISBNs, publisher, date — and the work link above.
      router.get('/metadata/edition/:editionKey', async (req: Request, res: Response) => {
        const parsed = EDITION_KEY_SCHEMA.safeParse(req.params.editionKey);
        if (!parsed.success) {
          badRequest(res, 'invalid_edition_key');
          return;
        }
        await run(res, async (p) => {
          const edition = await p.getEdition(parsed.data);
          if (edition === null) {
            throw new BooksMetadataError('not_found');
          }
          return edition;
        });
      });

      return router;
    },
  };
}