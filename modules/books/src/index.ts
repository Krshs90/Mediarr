import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { MediarrModule, ModuleContext } from '@mediarr/module-api';
import { BOOK_WANTED_RESPONSE_DTO, ERROR_RESPONSE } from '@mediarr/shared';
import { createOpenLibraryClient } from './metadata/openlibrary.js';
import {
  BooksMetadataError,
  type BooksMetadataErrorReason,
  type BooksMetadataProvider,
} from './metadata/types.js';
import {
  createBooksLibraryStore,
  toBookEditionDto,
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
  toBookEditionDto,
  type BookEditionCandidateRow,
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

/**
 * Creates the Books module (M7). Slice B (issue #43) lands the metadata
 * routes — book search (title/ISBN), author/work/edition lookups and
 * OpenLibrary cover art; slice D (issue #45) lands the quality grading
 * and the wanted list. OpenLibrary is anonymous, so the provider is
 * always built and there is no provider_not_configured path; passing
 * `metadataProvider` lets tests inject a fake without touching the network
 * — same seam as the TV, movies and music modules. UI views follow with
 * #46.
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
      // rows; the rows carry no hierarchy context yet — author/book names
      // land with the UI slice (#46), mirroring the music wanted route's
      // flat track DTO (#41).
      router.get('/wanted', async (_req: Request, res: Response) => {
        const [editions, profiles] = await Promise.all([
          library.listUpgradeCandidateEditions(),
          library.listQualityProfiles(),
        ]);
        res.json(
          BOOK_WANTED_RESPONSE_DTO.parse({
            upgradeCandidates: selectBookUpgradeCandidates(editions, profiles).map(
              toBookEditionDto,
            ),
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