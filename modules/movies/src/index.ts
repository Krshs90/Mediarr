import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { MediarrModule, ModuleContext } from '@mediarr/module-api';
import {
  ERROR_RESPONSE,
  MOVIE_COLLECTIONS_RESPONSE_DTO,
  MOVIE_MISSING_RESPONSE_DTO,
  MOVIE_WANTED_RESPONSE_DTO,
} from '@mediarr/shared';
import { createTmdbMovieClient } from './metadata/tmdb.js';
import {
  MovieMetadataError,
  type MovieMetadataErrorReason,
  type MovieMetadataProvider,
} from './metadata/types.js';
import {
  createMovieLibraryStore,
  toMovieCollectionDto,
  toMovieDto,
  type MovieLibraryStore,
} from './library/store.js';
import { selectUpgradeCandidates } from './quality/wanted.js';

export { createTmdbMovieClient } from './metadata/tmdb.js';
export type { TmdbClientOptions, TmdbFetch, TmdbFetchResponse } from './metadata/tmdb.js';
export { MovieMetadataError } from './metadata/types.js';
export type { MovieMetadataProvider } from './metadata/types.js';
export {
  runMovieImport,
  type MovieImportSummary,
  type MovieUnparsedReason,
} from './import/engine.js';
export {
  createMovieImportStore,
  type MovieFileWrite,
  type MovieImportItemRow,
  type MovieImportStore,
  type MovieRow,
} from './import/store.js';
export { parseMovieQuality, parseMovieYear } from './import/filename.js';
export {
  runMovieMetadataRefresh,
  toReleaseYear,
  type MovieMetadataRefreshSummary,
} from './metadata/refresh.js';
export {
  createMovieRefreshStore,
  type MovieCollectionRefRow,
  type MovieMetadataValues,
  type MovieRefreshRow,
  type MovieRefreshStore,
} from './metadata/refresh-store.js';
export {
  createMovieLibraryStore,
  parseMovieFileQualityOrNull,
  toCollectionMemberDto,
  toMovieCollectionDto,
  toMovieDto,
  type MovieCollectionMemberRow,
  type MovieCollectionRowWithMovies,
  type MovieLibraryRow,
  type MovieLibraryStore,
  type MovieQualityProfileRow,
} from './library/store.js';
export { isUpgrade, meetsProfile, qualityRank } from './quality/grade.js';
export { runMovieRegrade, type MovieRegradeSummary } from './quality/regrade.js';
export {
  createMovieRegradeStore,
  type MovieRegradeRow,
  type MovieRegradeStore,
} from './quality/regrade-store.js';
export { selectUpgradeCandidates } from './quality/wanted.js';
export { renderMovieFileName, type MovieNamingInput } from './naming/format.js';

export interface MoviesModuleOptions {
  /**
   * TMDB API key (v3 key or v4 read token). Optional: without it the
   * metadata routes answer 503 provider_not_configured.
   */
  tmdbApiKey?: string;
  /** Test seam: use this provider instead of building the real TMDB client. */
  metadataProvider?: MovieMetadataProvider;
  /** Test seam: use this store instead of querying ctx.db (issue #36). */
  libraryStore?: MovieLibraryStore;
}

// Provider failures are upstream problems, not client errors — except a
// missing movie (404) and quota pressure (429), which the caller can act on.
const STATUS_BY_REASON: Record<MovieMetadataErrorReason, number> = {
  not_found: 404,
  rate_limited: 429,
  unauthorized: 502,
  upstream: 502,
  timeout: 502,
  unreachable: 502,
  invalid_response: 502,
};

const SEARCH_QUERY_SCHEMA = z.string().trim().min(1).max(100);
const TMDB_ID_SCHEMA = z.coerce.number().int().positive().max(2_147_483_647);

/**
 * Creates the Movies module (M5, issue #34 lands the metadata routes). The
 * metadata provider is built once per instance; passing `metadataProvider`
 * lets tests inject a fake without touching the network — same seams as the
 * TV module.
 */
export function createMoviesModule(options: MoviesModuleOptions = {}): MediarrModule {
  const provider: MovieMetadataProvider | null =
    options.metadataProvider ??
    (options.tmdbApiKey ? createTmdbMovieClient({ apiKey: options.tmdbApiKey }) : null);

  function requireProvider(res: Response): MovieMetadataProvider | null {
    if (provider) return provider;
    res.status(503).json(ERROR_RESPONSE.parse({ error: 'provider_not_configured' }));
    return null;
  }

  function respondError(res: Response, reason: MovieMetadataErrorReason): void {
    // eslint-disable-next-line security/detect-object-injection -- reason is a MovieMetadataErrorReason union member, never user input
    res.status(STATUS_BY_REASON[reason]).json(ERROR_RESPONSE.parse({ error: reason }));
  }

  async function run(res: Response, work: (p: MovieMetadataProvider) => Promise<unknown>): Promise<void> {
    const active = requireProvider(res);
    if (!active) return;
    try {
      const result = await work(active);
      res.json(result);
    } catch (error) {
      if (error instanceof MovieMetadataError) {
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
      id: 'movies',
      name: 'Movies',
      version: '0.1.0',
      description:
        'Movie library tracking — the Radarr-equivalent module. Import, metadata and collection views ship across M5; the library UI lands with slice F.',
    },
    createRouter(ctx: ModuleContext): Router {
      const router = Router();
      const library = options.libraryStore ?? createMovieLibraryStore(ctx.db);

      // Library views (issue #36): read-only over the tracked library, so —
      // like the TV module's calendar/missing (#102) — any signed-in user
      // may query them. Mutations (the collection monitored toggle, the
      // refresh trigger) are admin-only under /api/v1/movies.
      router.get('/missing', async (_req: Request, res: Response) => {
        const rows = await library.listMissingMovies();
        res.json(MOVIE_MISSING_RESPONSE_DTO.parse({ movies: rows.map(toMovieDto) }));
      });

      // Wanted list (issue #37): the Radarr-parity pair — movies with no
      // file plus movies whose stored grade ranks below their effective
      // profile's cutoff. Pure selection over store rows; user-scoped
      // read like the other library views.
      router.get('/wanted', async (_req: Request, res: Response) => {
        const [missing, withFile, profiles] = await Promise.all([
          library.listMissingMovies(),
          library.listMoviesWithFile(),
          library.listQualityProfiles(),
        ]);
        res.json(
          MOVIE_WANTED_RESPONSE_DTO.parse({
            missing: missing.map(toMovieDto),
            upgradeCandidates: selectUpgradeCandidates(withFile, profiles).map(toMovieDto),
          }),
        );
      });

      router.get('/collections', async (_req: Request, res: Response) => {
        const collections = await library.listCollections();
        res.json(
          MOVIE_COLLECTIONS_RESPONSE_DTO.parse({
            collections: collections.map(toMovieCollectionDto),
          }),
        );
      });

      router.get('/metadata/search', async (req: Request, res: Response) => {
        const parsed = SEARCH_QUERY_SCHEMA.safeParse(req.query.q);
        if (!parsed.success) {
          badRequest(res, 'invalid_query');
          return;
        }
        await run(res, (p) => p.searchMovies(parsed.data));
      });

      router.get('/metadata/movie/:tmdbId', async (req: Request, res: Response) => {
        const parsed = TMDB_ID_SCHEMA.safeParse(req.params.tmdbId);
        if (!parsed.success) {
          badRequest(res, 'invalid_movie_id');
          return;
        }
        await run(res, async (p) => {
          const movie = await p.getMovie(parsed.data);
          if (movie === null) {
            throw new MovieMetadataError('not_found');
          }
          return movie;
        });
      });

      return router;
    },
  };
}