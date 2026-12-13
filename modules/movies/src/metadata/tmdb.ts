import { z } from 'zod';
import type { MovieMetadata, MovieMetadataSearchHit } from '@mediarr/shared';
import { MovieMetadataError, type MovieMetadataProvider } from './types.js';

/**
 * TMDB (themoviedb.org) metadata client — the movie metadata provider
 * (issue #34). Mirrors the TV module's client (issue #23): the same wire
 * core, throttle, TTL cache and static error codes, aimed at the movie
 * endpoints (/search/movie and /movie/{id}).
 *
 * The transport skeleton is duplicated from modules/tv on purpose: modules
 * are self-contained workspaces (QWEN.md), so each owns its provider. A
 * shared extraction is a cleanup candidate if a third metadata module lands.
 *
 * Rate limiting + caching: every upstream call goes through a
 * minimum-interval throttle (conservative by default) and successful
 * responses are cached with a TTL, so repeated UI lookups don't burn quota.
 */

const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w500';
const DEFAULT_TIMEOUT_MS = 10_000;
/** Comfortably under TMDB's published limits; keeps bursts polite. */
const DEFAULT_MIN_REQUEST_INTERVAL_MS = 250;
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;
const SEARCH_PAGE_SIZE = 20;

export interface TmdbClientOptions {
  apiKey: string;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: TmdbFetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  cacheTtlMs?: number;
}

export interface TmdbFetchResponse {
  status: number;
  json(): Promise<unknown>;
}

export type TmdbFetch = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<TmdbFetchResponse>;

// Upstream response shapes. TMDB mixes null and "" for unknown values, so
// string fields accept both and normalize to null via toNullable().
const nullableString = z.string().nullish().transform((v) => toNullable(v));

const searchResponseSchema = z.object({
  results: z.array(
    z.object({
      id: z.number(),
      title: z.string(),
      overview: nullableString,
      poster_path: nullableString,
      release_date: nullableString,
    }),
  ),
});

const movieResponseSchema = z.object({
  id: z.number(),
  title: z.string(),
  overview: nullableString,
  poster_path: nullableString,
  backdrop_path: nullableString,
  release_date: nullableString,
  runtime: z.number().nullish(),
  genres: z.array(z.object({ name: z.string() })).nullish(),
  belongs_to_collection: z.object({ id: z.number(), name: z.string() }).nullish(),
});

function toNullable(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function toImageUrl(path: string | null): string | null {
  return path === null ? null : `${TMDB_IMAGE_BASE_URL}${path}`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Guards numeric path segments at the client boundary: the route layer
 * validates with zod, but the provider must not trust callers — a
 * non-integer here would corrupt the request URL's structure.
 */
function toPathId(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 2_147_483_647) {
    throw new TypeError(`TMDB request rejected: invalid ${name}`);
  }
  return value;
}

/**
 * Builds request URLs against the fixed TMDB host. Path segments are fixed
 * strings or guard-validated integers; all user input goes through
 * searchParams, where the URL API encodes it — the host and scheme can
 * never be influenced by callers.
 */
const TMDB_API_VERSION_PATH = new URL(TMDB_BASE_URL).pathname; // '/3'

function buildTmdbUrl(
  pathSegments: ReadonlyArray<string | number>,
  query: Record<string, string | number> = {},
): string {
  const url = new URL(TMDB_BASE_URL);
  url.pathname = `${TMDB_API_VERSION_PATH}/${pathSegments.map(String).join('/')}`;
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

interface CacheEntry {
  expiresAt: number;
  value: unknown;
}

export function createTmdbMovieClient(options: TmdbClientOptions): MovieMetadataProvider {
  const fetchImpl: TmdbFetch = options.fetchImpl ?? globalThis.fetch;
  // TMDB accepts two credential shapes: v3 API keys travel as the api_key
  // query parameter; v4 read tokens are JWTs and travel as bearer tokens.
  const useBearer = /^ey[^.]+\.[^.]+\.[^.]+$/.test(options.apiKey);
  const authQuery: Record<string, string> = useBearer ? {} : { api_key: options.apiKey };
  const authHeader: Record<string, string> = useBearer
    ? { authorization: `Bearer ${options.apiKey}` }
    : {};
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const minIntervalMs = options.minRequestIntervalMs ?? DEFAULT_MIN_REQUEST_INTERVAL_MS;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;

  const cache = new Map<string, CacheEntry>();
  // -Infinity so the first request is never throttled.
  let lastRequestAt = Number.NEGATIVE_INFINITY;

  async function request<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const cached = cache.get(path);
    const timestamp = now();
    if (cached && cached.expiresAt > timestamp) {
      return cached.value as T;
    }

    // Throttle: never issue requests closer together than minIntervalMs.
    const waitMs = lastRequestAt + minIntervalMs - timestamp;
    if (waitMs > 0) {
      await sleep(waitMs);
    }

    let response: TmdbFetchResponse;
    try {
      response = await fetchImpl(path, {
        headers: { accept: 'application/json', ...authHeader },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new MovieMetadataError(classifyFetchError(error));
    }
    lastRequestAt = now();

    if (response.status === 404) {
      throw new MovieMetadataError('not_found');
    }
    if (response.status === 401) {
      throw new MovieMetadataError('unauthorized');
    }
    if (response.status === 429) {
      throw new MovieMetadataError('rate_limited');
    }
    if (response.status < 200 || response.status >= 300) {
      throw new MovieMetadataError('upstream');
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new MovieMetadataError('invalid_response');
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new MovieMetadataError('invalid_response');
    }

    cache.set(path, { expiresAt: now() + cacheTtlMs, value: parsed.data });
    return parsed.data;
  }

  return {
    async searchMovies(query: string): Promise<MovieMetadataSearchHit[]> {
      const url = buildTmdbUrl(['search', 'movie'], { query, page: 1, ...authQuery });
      const body = await request(url, searchResponseSchema);
      return body.results.slice(0, SEARCH_PAGE_SIZE).map((hit) => ({
        tmdbId: hit.id,
        title: hit.title,
        overview: hit.overview,
        posterUrl: toImageUrl(hit.poster_path),
        releaseDate: hit.release_date,
      }));
    },

    async getMovie(tmdbId: number): Promise<MovieMetadata | null> {
      const url = buildTmdbUrl(['movie', toPathId(tmdbId, 'movie id')], authQuery);
      const body = await request(url, movieResponseSchema);
      return {
        tmdbId: body.id,
        title: body.title,
        overview: body.overview,
        posterUrl: toImageUrl(body.poster_path),
        backdropUrl: toImageUrl(body.backdrop_path),
        releaseDate: body.release_date,
        runtimeMinutes: body.runtime ?? null,
        genres: (body.genres ?? []).map((genre) => genre.name),
        collection:
          body.belongs_to_collection === null || body.belongs_to_collection === undefined
            ? null
            : {
                tmdbId: body.belongs_to_collection.id,
                name: body.belongs_to_collection.name,
              },
      };
    },
  };
}

/** Maps a thrown fetch error to a static reason code (mirrors the TV client). */
export function classifyFetchError(error: unknown): 'timeout' | 'unreachable' {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return 'timeout';
  }
  return 'unreachable';
}