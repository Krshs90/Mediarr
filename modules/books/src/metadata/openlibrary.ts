import { z } from 'zod';
import type {
  BookAuthorMetadata,
  BookEditionMetadata,
  BookMetadataSearchHit,
  BookWorkMetadata,
} from '@mediarr/shared';
import { BooksMetadataError, type BooksMetadataProvider } from './types.js';

/**
 * OpenLibrary metadata client — the books metadata provider (M7, issue
 * #43). Mirrors the music module's MusicBrainz client (#39): the same wire
 * core, throttle, TTL cache and static error codes, aimed at OpenLibrary's
 * .json endpoints and the deterministic covers.openlibrary.org image URLs.
 *
 * The transport skeleton is duplicated from modules/music on purpose:
 * modules are self-contained workspaces (QWEN.md), so each owns its
 * provider. A shared extraction is a cleanup candidate now that a fourth
 * metadata module is landing.
 *
 * OpenLibrary specifics (policy: https://openlibrary.org/developers/api):
 * - No API key. A descriptive User-Agent is REQUIRED; anonymous clients
 *   should stay around one request per second — the default throttle
 *   implements that for every upstream call.
 * - Rate limiting answers 429 (and 503 under load); both map to
 *   rate_limited, like MusicBrainz's 503.
 * - Search is plain-text Solr: raw user input passes through URL-encoded
 *   (it can never influence the host or path), and an ISBN-shaped query
 *   switches to the `isbn:` qualifier so barcode-style lookups land on the
 *   edition's work. `asin:` parses but indexes nothing (live-verified: 200
 *   with zero hits), so ASIN lookup is a documented non-goal (#43).
 * - Keys are bare OLIDs ("OL26320A") — the library tables' convention —
 *   stripped from the "/authors/", "/works/", "/books/" path prefixes the
 *   API uses internally. Suffix letters identify the entity type: A=author,
 *   W=work, M=edition; every path segment is guard-validated.
 * - Dates are free-form strings ("3 January 1892", "January 1938", "2012")
 *   — passed through as stored or parsed to a year, never normalized.
 * - Cover art is deterministic: covers.openlibrary.org/b/id/{id}-L.jpg
 *   from a cover id, no manifest fetch (unlike CASA). A missing/non-positive
 *   id degrades coverImageUrl to null rather than failing the lookup.
 */

const OPENLIBRARY_BASE_URL = 'https://openlibrary.org';
const COVER_BASE_URL = 'https://covers.openlibrary.org';
const DEFAULT_TIMEOUT_MS = 10_000;
/** One request per second keeps well under OpenLibrary's anonymous limits. */
const DEFAULT_MIN_REQUEST_INTERVAL_MS = 1_100;
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;
/**
 * Lookups allowed to wait for a throttle slot. At the default interval the
 * last one starts within ~9 s, inside DEFAULT_TIMEOUT_MS; any more are
 * refused as rate_limited rather than left hanging.
 */
const MAX_QUEUED_REQUESTS = 8;
/** OL's UA policy wants "App/Version (contact)"; the repo URL is the contact. */
const DEFAULT_USER_AGENT = 'Mediarr (https://github.com/brandenk514/Mediarr)';
const SEARCH_PAGE_SIZE = 20;
/** First page of an author's bibliography; pagination is a later slice's concern. */
const AUTHOR_WORKS_PAGE_SIZE = 100;

export interface OpenLibraryClientOptions {
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: OpenLibraryFetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  cacheTtlMs?: number;
  /** Overrides the default User-Agent; OL requires a descriptive one. */
  userAgent?: string;
}

export interface OpenLibraryFetchResponse {
  status: number;
  json(): Promise<unknown>;
}

export type OpenLibraryFetch = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<OpenLibraryFetchResponse>;

// --- Upstream response shapes -------------------------------------------
// OpenLibrary omits fields freely and stores dates as free-form strings,
// so optional values validate loosely and normalize through the toNullable*
// helpers — never guessed. Every shape below was live-verified against the
// real API on 2026-12-16 (issue #43).

/**
 * zod v4 requires a key to be present for bare `z.unknown()`, and
 * OpenLibrary omits optional fields entirely — every loose field goes
 * through this (same posture as the MusicBrainz client).
 */
const looseField = z.unknown().optional();

const searchSchema = z.object({
  docs: z
    .array(
      z.object({
        key: z.string(),
        title: looseField,
        author_name: z.array(looseField).nullish(),
        first_publish_year: looseField,
        cover_i: looseField,
      }),
    )
    .nullish(),
});

const authorSchema = z.object({
  key: z.string(),
  name: z.string(),
  personal_name: looseField,
  alternate_names: z.array(looseField).nullish(),
  birth_date: looseField,
  death_date: looseField,
});

// The author bibliography endpoint answers with { size, entries } — the
// array is `entries`, not `works` (live-verified), and entries are work
// records carrying `covers` (an array), not the search index's `cover_i`.
const authorWorksSchema = z.object({
  entries: z
    .array(
      z.object({
        key: z.string(),
        title: z.string(),
        covers: z.array(looseField).nullish(),
      }),
    )
    .nullish(),
});

const workSchema = z.object({
  key: z.string(),
  title: z.string(),
  first_publish_date: looseField,
  covers: z.array(looseField).nullish(),
  // Live-verified: work records nest the author reference —
  // { author: { key: "/authors/OL…A" }, type: … } — unlike edition records,
  // which carry a flat { key } (see editionSchema).
  authors: z.array(z.object({ author: z.object({ key: looseField }).nullish() })).nullish(),
});

const editionSchema = z.object({
  key: z.string(),
  title: z.string(),
  publish_date: looseField,
  publishers: z.array(looseField).nullish(),
  isbn_10: z.array(looseField).nullish(),
  isbn_13: z.array(looseField).nullish(),
  covers: z.array(looseField).nullish(),
  works: z.array(z.object({ key: looseField })).nullish(),
  authors: z.array(z.object({ key: looseField })).nullish(),
});

function toNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function toNullableInt(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

/** Non-empty trimmed strings from a loose array; nulls and blanks drop out. */
function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => toNullableString(entry))
    .filter((entry): entry is string => entry !== null);
}

/**
 * Year from an OL free-form date ("January 1938", "September 3, 2001",
 * "2012", 1937) — the first four-digit run, parsed, never invented.
 */
function toYear(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  if (typeof value === 'string') {
    const match = /(\d{4})/.exec(value);
    return match === null ? null : Number(match[1]);
  }
  return null;
}

/** A positive cover id from a loose value (number or numeric string). */
function toCoverId(value: unknown): number | null {
  const id = toNullableInt(value);
  return id !== null && id > 0 ? id : null;
}

/** A loose cover value (scalar id or list element) as its image URL. */
function toCoverImageUrl(value: unknown): string | null {
  const id = toCoverId(value);
  return id === null ? null : buildCoverUrl(id);
}

/** The first positive cover id of a list, as its deterministic image URL. */
function firstCoverImageUrl(covers: unknown): string | null {
  if (!Array.isArray(covers)) return null;
  for (const entry of covers) {
    const url = toCoverImageUrl(entry);
    if (url !== null) return url;
  }
  return null;
}

function buildCoverUrl(coverId: number): string {
  const url = new URL(COVER_BASE_URL);
  url.pathname = `/b/id/${coverId}-L.jpg`;
  return url.toString();
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** OLID shape per entity type: A=author, W=work, M=edition (live-verified). */
const OLID_SUFFIX = {
  author: 'A',
  work: 'W',
  edition: 'M',
} as const;

type OlEntityKind = keyof typeof OLID_SUFFIX;

const OLID_PATTERN = /^OL\d+[AWM]$/;

/**
 * Guards OLID path segments at the client boundary: the route layer
 * validates with zod, but the provider must not trust callers — a malformed
 * key here would corrupt the request URL's structure. OLIDs are uppercase;
 * the suffix must match the entity being fetched, so getAuthor('OL…W')
 * fails before any request leaves.
 */
function toPathKey(value: string, kind: OlEntityKind): string {
  if (!OLID_PATTERN.test(value) || !value.endsWith(OLID_SUFFIX[kind])) {
    throw new TypeError(`books metadata request rejected: invalid ${kind} key`);
  }
  return value;
}

/**
 * Strips the API's path prefix from a key reference ("/works/OL27482W" →
 * "OL27482W") and validates the OLID for the expected entity type. Null
 * for anything else — unusable references are dropped, never guessed.
 */
function toBareKey(value: unknown, prefix: string, kind: OlEntityKind): string | null {
  if (typeof value !== 'string' || !value.startsWith(`${prefix}/`)) return null;
  const key = value.slice(prefix.length + 1);
  return OLID_PATTERN.test(key) && key.endsWith(OLID_SUFFIX[kind]) ? key : null;
}

/**
 * Builds request URLs against the fixed OpenLibrary host. Path segments are
 * fixed strings or guard-validated OLIDs; all user input goes through
 * searchParams, where the URL API encodes it — the host and scheme can
 * never be influenced by callers.
 */
function buildOlUrl(
  pathSegments: ReadonlyArray<string>,
  query: Record<string, string> = {},
): string {
  const url = new URL(OPENLIBRARY_BASE_URL);
  url.pathname = `/${pathSegments.join('/')}`;
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

/**
 * ISBN-shaped queries (hyphens/spaces stripped) switch to the `isbn:`
 * qualifier so barcode-style lookups resolve; anything else passes through
 * as plain-text Solr search. ASINs get no special casing — OL parses
 * `asin:` but indexes none, so they answer an empty search (#43).
 */
function toSearchQuery(query: string): string {
  const compact = query.replace(/[-\s]/g, '').toUpperCase();
  if (/^\d{9}[\dX]$/.test(compact) || /^\d{13}$/.test(compact)) {
    return `isbn:${compact}`;
  }
  return query;
}

interface CacheEntry {
  expiresAt: number;
  value: unknown;
}

export function createOpenLibraryClient(
  options: OpenLibraryClientOptions = {},
): BooksMetadataProvider {
  const fetchImpl: OpenLibraryFetch = options.fetchImpl ?? globalThis.fetch;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const minIntervalMs = options.minRequestIntervalMs ?? DEFAULT_MIN_REQUEST_INTERVAL_MS;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;

  const cache = new Map<string, CacheEntry>();
  // -Infinity so the first request is never throttled.
  let lastRequestAt = Number.NEGATIVE_INFINITY;
  // Serialize slot reservations so parallel calls cannot read the same
  // lastRequestAt and fire together (#299).
  let throttleTail: Promise<void> = Promise.resolve();
  let queuedRequests = 0;
  // Lookups under way, by URL, so identical parallel calls share one slot.
  const inFlight = new Map<string, Promise<unknown>>();

  const baseHeaders: Record<string, string> = {
    accept: 'application/json',
    'user-agent': userAgent,
  };

  function shareInFlight<T>(url: string, load: () => Promise<T>): Promise<T> {
    const pending = inFlight.get(url);
    if (pending) return pending as Promise<T>;
    const started = load().finally(() => {
      inFlight.delete(url);
    });
    inFlight.set(url, started);
    return started;
  }

  async function waitForThrottleSlot(): Promise<void> {
    if (queuedRequests >= MAX_QUEUED_REQUESTS) {
      throw new BooksMetadataError('rate_limited');
    }
    queuedRequests += 1;
    const previous = throttleTail;
    let release: (() => void) | undefined;
    throttleTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const waitMs = lastRequestAt + minIntervalMs - now();
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      lastRequestAt = now();
    } finally {
      queuedRequests -= 1;
      release?.();
    }
  }

  async function throttledFetch(url: string): Promise<OpenLibraryFetchResponse> {
    await waitForThrottleSlot();
    try {
      return await fetchImpl(url, {
        headers: baseHeaders,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new BooksMetadataError(classifyFetchError(error));
    }
  }

  async function request<T>(url: string, schema: z.ZodType<T>): Promise<T> {
    const cached = cache.get(url);
    const timestamp = now();
    if (cached && cached.expiresAt > timestamp) {
      return cached.value as T;
    }
    return shareInFlight(url, () => fetchAndCache(url, schema));
  }

  async function fetchAndCache<T>(url: string, schema: z.ZodType<T>): Promise<T> {
    const response = await throttledFetch(url);

    if (response.status === 404) {
      throw new BooksMetadataError('not_found');
    }
    // OL signals rate limiting with 429 (503 under load); both map to the
    // static reason, like MusicBrainz's 503.
    if (response.status === 429 || response.status === 503) {
      throw new BooksMetadataError('rate_limited');
    }
    if (response.status < 200 || response.status >= 300) {
      throw new BooksMetadataError('upstream');
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new BooksMetadataError('invalid_response');
    }
    // Error bodies carrying a string `error` map to the static reason; the
    // upstream text never leaves the client.
    if (
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof (body as { error: unknown }).error === 'string'
    ) {
      throw new BooksMetadataError('invalid_response');
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new BooksMetadataError('invalid_response');
    }

    cache.set(url, { expiresAt: now() + cacheTtlMs, value: parsed.data });
    return parsed.data;
  }

  return {
    async searchBooks(query: string): Promise<BookMetadataSearchHit[]> {
      const url = buildOlUrl(['search.json'], {
        q: toSearchQuery(query),
        limit: String(SEARCH_PAGE_SIZE),
      });
      const body = await request(url, searchSchema);
      const hits: BookMetadataSearchHit[] = [];
      for (const doc of body.docs ?? []) {
        // Search answers with works and editions alike; anything else is
        // not navigable in this flow and is dropped, never guessed.
        const workKey = toBareKey(doc.key, '/works', 'work');
        const editionKey = workKey === null ? toBareKey(doc.key, '/books', 'edition') : null;
        if (workKey === null && editionKey === null) continue;
        hits.push({
          workKey,
          editionKey,
          // Empty string when OL provides no title — never invented.
          title: toNullableString(doc.title) ?? '',
          authorNames: toStringArray(doc.author_name),
          firstPublishYear: toNullableInt(doc.first_publish_year),
          coverImageUrl: toCoverImageUrl(doc.cover_i),
        });
      }
      return hits.slice(0, SEARCH_PAGE_SIZE);
    },

    async getAuthor(authorKey: string): Promise<BookAuthorMetadata | null> {
      const key = toPathKey(authorKey, 'author');
      const author = await request(
        buildOlUrl(['authors', `${key}.json`]),
        authorSchema,
      );
      const works = await request(
        buildOlUrl(['authors', key, 'works.json'], {
          limit: String(AUTHOR_WORKS_PAGE_SIZE),
        }),
        authorWorksSchema,
      );
      const refs: BookAuthorMetadata['works'] = [];
      for (const entry of works.entries ?? []) {
        const workKey = toBareKey(entry.key, '/works', 'work');
        if (workKey === null) continue;
        refs.push({
          workKey,
          title: toNullableString(entry.title) ?? '',
          coverImageUrl: firstCoverImageUrl(entry.covers),
        });
      }
      return {
        authorKey: key,
        name: author.name,
        personalName: toNullableString(author.personal_name),
        alternateNames: toStringArray(author.alternate_names),
        // Free-form as stored ("3 January 1892") — never normalized.
        birthDate: toNullableString(author.birth_date),
        deathDate: toNullableString(author.death_date),
        works: refs,
      };
    },

    async getWork(workKey: string): Promise<BookWorkMetadata | null> {
      const key = toPathKey(workKey, 'work');
      const body = await request(buildOlUrl(['works', `${key}.json`]), workSchema);
      const authors: BookWorkMetadata['authors'] = [];
      for (const entry of body.authors ?? []) {
        const bare = toBareKey(entry.author?.key, '/authors', 'author');
        if (bare !== null) authors.push({ authorKey: bare });
      }
      return {
        workKey: key,
        title: toNullableString(body.title) ?? '',
        firstPublishYear: toYear(body.first_publish_date),
        coverImageUrl: firstCoverImageUrl(body.covers),
        authors,
      };
    },

    async getEdition(editionKey: string): Promise<BookEditionMetadata | null> {
      const key = toPathKey(editionKey, 'edition');
      const body = await request(buildOlUrl(['books', `${key}.json`]), editionSchema);
      const authors: BookEditionMetadata['authors'] = [];
      for (const entry of body.authors ?? []) {
        const bare = toBareKey(entry.key, '/authors', 'author');
        if (bare !== null) authors.push({ authorKey: bare });
      }
      return {
        editionKey: key,
        title: toNullableString(body.title) ?? '',
        // Free-form as stored ("2012", "1964") — never normalized.
        publishDate: toNullableString(body.publish_date),
        publishers: toStringArray(body.publishers),
        isbn10: toStringArray(body.isbn_10),
        isbn13: toStringArray(body.isbn_13),
        coverImageUrl: firstCoverImageUrl(body.covers),
        // The edition's work, when the record links one.
        workKey: toBareKey(body.works?.[0]?.key, '/works', 'work'),
        authors,
      };
    },
  };
}

/** Maps a thrown fetch error to a static reason code (mirrors the music client). */
export function classifyFetchError(error: unknown): 'timeout' | 'unreachable' {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return 'timeout';
  }
  return 'unreachable';
}