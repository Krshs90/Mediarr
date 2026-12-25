import { z } from 'zod';
import type {
  MusicAlbumMetadata,
  MusicMetadata,
  MusicMetadataSearchHit,
  MusicReleaseMetadata,
} from '@mediarr/shared';
import { MusicMetadataError, type MusicMetadataProvider } from './types.js';

/**
 * MusicBrainz + Cover Art Archive metadata client — the music metadata
 * provider (M6, issue #39). Mirrors the movies module's TMDB client (#34):
 * the same wire core, throttle, TTL cache and static error codes, aimed at
 * MusicBrainz's /ws/2 endpoints and the CASA cover-art manifest.
 *
 * The transport skeleton is duplicated from modules/movies on purpose:
 * modules are self-contained workspaces (QWEN.md), so each owns its
 * provider. A shared extraction is a cleanup candidate now that a third
 * metadata module is landing.
 *
 * MusicBrainz specifics (policy: https://musicbrainz.org/doc/API_Rate_Limit):
 * - No API key. A descriptive User-Agent is REQUIRED, and anonymous
 *   clients should stay at roughly one request per second — the default
 *   throttle implements that for every upstream call, CASA included.
 * - Rate limiting answers 503 (+ Retry-After), not 429; both map to
 *   rate_limited.
 * - Search uses Lucene syntax; raw user input is phrase-quoted (with
 *   escapes) so it can never inject operators and 400 the query.
 * - Cover art is best-effort: any CASA outcome other than a parseable
 *   manifest (404 = "no art", an outage, garbage) degrades coverArtUrl to
 *   null rather than failing the album lookup.
 */

const MUSICBRAINZ_BASE_URL = 'https://musicbrainz.org/ws/2';
const CASA_BASE_URL = 'https://coverartarchive.org';
const MUSICBRAINZ_API_PATH = new URL(MUSICBRAINZ_BASE_URL).pathname; // '/ws/2'
const DEFAULT_TIMEOUT_MS = 10_000;
/** One request per second keeps well under MusicBrainz's anonymous limits. */
const DEFAULT_MIN_REQUEST_INTERVAL_MS = 1_100;
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;
/**
 * Lookups allowed to wait for a throttle slot. At the default interval the
 * last one starts within ~9 s, inside DEFAULT_TIMEOUT_MS; any more are
 * refused as rate_limited rather than left hanging.
 */
const MAX_QUEUED_REQUESTS = 8;
/** MB's UA policy wants "App/Version (contact)"; the repo URL is the contact. */
const DEFAULT_USER_AGENT = 'Mediarr (https://github.com/brandenk514/Mediarr)';
const SEARCH_PAGE_SIZE = 20;

export interface MusicBrainzClientOptions {
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: MusicBrainzFetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  minRequestIntervalMs?: number;
  cacheTtlMs?: number;
  /** Overrides the default User-Agent; MB requires a descriptive one. */
  userAgent?: string;
}

export interface MusicBrainzFetchResponse {
  status: number;
  json(): Promise<unknown>;
}

export type MusicBrainzFetch = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<MusicBrainzFetchResponse>;

// --- Upstream response shapes -------------------------------------------
// MusicBrainz omits fields freely and mixes types (numbers as strings,
// dates as "1992" or "1992-06"), so optional values validate loosely and
// normalize through the toNullable*/toYear helpers — never guessed.

/**
 * zod v4 requires a key to be present for bare `z.unknown()`, and
 * MusicBrainz omits optional fields entirely — every loose field goes
 * through this.
 */
const looseField = z.unknown().optional();

const artistSearchSchema = z.object({
  artists: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        disambiguation: looseField,
        score: looseField,
      }),
    )
    .nullish(),
});

const artistSchema = z.object({
  id: z.string(),
  name: z.string(),
  'sort-name': looseField,
  disambiguation: looseField,
  type: looseField,
  country: looseField,
  'life-span': z.object({ begin: looseField }).nullish(),
  'release-groups': z
    .array(z.object({ id: z.string(), title: z.string(), disambiguation: looseField }))
    .nullish(),
});

const releaseGroupSchema = z.object({
  id: z.string(),
  title: z.string(),
  disambiguation: looseField,
  // Live-verified shape: release groups carry `first-release-date`
  // ("1963-03-22" or "1963"), not a primary-event object.
  'first-release-date': looseField,
  releases: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        date: looseField,
        country: looseField,
        // Edition marker ("mono, 1st press", …) — what lets a UI tell two
        // editions of one album apart.
        disambiguation: looseField,
      }),
    )
    .nullish(),
});

const releaseSchema = z.object({
  id: z.string(),
  title: z.string(),
  date: looseField,
  country: looseField,
  media: z
    .array(
      z.object({
        position: looseField,
        // Live-verified: the key is `tracks` (each entry's own `id` is the
        // TRACK MBID; the RECORDING MBID lives under `recording`).
        tracks: z
          .array(
            z.object({
              id: looseField,
              title: looseField,
              position: looseField,
              length: looseField,
              recording: z.object({ id: looseField, length: looseField }).nullish(),
              'artist-credit': z.array(z.object({ name: looseField })).nullish(),
            }),
          )
          .nullish(),
      }),
    )
    .nullish(),
});

/**
 * CASA manifest: images with type tags ("Front", …) and sized thumbnails.
 * Live-verified: the thumbnail keys are `large` (500px) and `small`
 * (250px) — not the size numbers some docs suggest.
 */
const casaResponseSchema = z.object({
  images: z
    .array(
      z.object({
        types: z.array(z.string()).nullish(),
        thumbnails: z.object({ small: looseField, large: looseField }).nullish(),
      }),
    )
    .nullish(),
});

function toNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function toNullableInt(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

/** Year from an MB date-ish value ("1992", "1992-06", 1992, {year}) — parsed, never invented. */
function toYear(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  if (typeof value === 'string') {
    const match = /^(\d{4})/.exec(value.trim());
    return match === null ? null : Number(match[1]);
  }
  if (typeof value === 'object' && value !== null) {
    return toYear((value as { year?: unknown }).year);
  }
  return null;
}

/** Credited artist names joined in MB order; joinphrases are dropped, not guessed. */
function creditNames(
  credit: ReadonlyArray<{ name?: unknown }> | null | undefined,
): string | null {
  if (credit === null || credit === undefined || credit.length === 0) return null;
  const names = credit
    .map((entry) => toNullableString(entry.name))
    .filter((name): name is string => name !== null);
  return names.length === 0 ? null : names.join(', ');
}

/** The CASA front cover (500px preferred, 250px fallback); only "Front" counts. */
function frontCoverUrl(body: unknown): string | null {
  const parsed = casaResponseSchema.safeParse(body);
  if (!parsed.success) return null;
  for (const image of parsed.data.images ?? []) {
    if (!(image.types ?? []).includes('Front')) continue;
    const thumbnails = image.thumbnails ?? {};
    const url = toNullableString(thumbnails.large) ?? toNullableString(thumbnails.small);
    if (url !== null) return url;
  }
  return null;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const MBID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Guards MBID path segments at the client boundary: the route layer
 * validates with zod, but the provider must not trust callers — a malformed
 * id here would corrupt the request URL's structure. MBIDs are UUIDs; the
 * lowercased form keeps cache keys stable for case-variant callers.
 */
function toPathMbid(value: string, name: string): string {
  if (!MBID_PATTERN.test(value)) {
    throw new TypeError(`music metadata request rejected: invalid ${name}`);
  }
  return value.toLowerCase();
}

/**
 * Builds request URLs against the fixed MusicBrainz/CASA hosts. Path
 * segments are fixed strings or guard-validated MBIDs; all user input goes
 * through searchParams, where the URL API encodes it — the host and scheme
 * can never be influenced by callers.
 */
function buildMbUrl(
  pathSegments: ReadonlyArray<string>,
  query: Record<string, string> = {},
): string {
  const url = new URL(MUSICBRAINZ_BASE_URL);
  url.pathname = `${MUSICBRAINZ_API_PATH}/${pathSegments.join('/')}`;
  url.searchParams.set('fmt', 'json');
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function buildCasaUrl(pathSegments: ReadonlyArray<string>): string {
  const url = new URL(CASA_BASE_URL);
  url.pathname = `/${pathSegments.join('/')}`;
  return url.toString();
}

/**
 * MB search speaks Lucene; a raw query containing operators (:, AND, …)
 * would 400. Phrase-quoting with escapes keeps the user's term intact —
 * matching how a name is spelled — without ever rewriting it.
 */
function toSearchPhrase(query: string): string {
  return `"${query.replace(/["\\]/g, '\\$&')}"`;
}

interface CacheEntry {
  expiresAt: number;
  value: unknown;
}

export function createMusicBrainzClient(
  options: MusicBrainzClientOptions = {},
): MusicMetadataProvider {
  const fetchImpl: MusicBrainzFetch = options.fetchImpl ?? globalThis.fetch;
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
      throw new MusicMetadataError('rate_limited');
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

  /** Single polite throttle for both hosts: MB's guidance, CASA tolerated. */
  async function throttledFetch(url: string): Promise<MusicBrainzFetchResponse> {
    await waitForThrottleSlot();
    try {
      return await fetchImpl(url, {
        headers: baseHeaders,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new MusicMetadataError(classifyFetchError(error));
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
      throw new MusicMetadataError('not_found');
    }
    // MusicBrainz signals rate limiting with 503 + Retry-After, not 429.
    if (response.status === 429 || response.status === 503) {
      throw new MusicMetadataError('rate_limited');
    }
    if (response.status < 200 || response.status >= 300) {
      throw new MusicMetadataError('upstream');
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new MusicMetadataError('invalid_response');
    }
    // MB error bodies carry { error: "..." } — mapped to the static reason,
    // the upstream text never leaves the client.
    if (
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof (body as { error: unknown }).error === 'string'
    ) {
      throw new MusicMetadataError('invalid_response');
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new MusicMetadataError('invalid_response');
    }

    cache.set(url, { expiresAt: now() + cacheTtlMs, value: parsed.data });
    return parsed.data;
  }

  /**
   * Best-effort CASA fetch: anything but a parseable manifest yields null.
   * Only a full throttle queue throws: CASA was never asked, so the caller
   * must not cache that as an answer.
   */
  async function fetchCasaBestEffort(url: string): Promise<unknown> {
    let response: MusicBrainzFetchResponse;
    try {
      response = await throttledFetch(url);
    } catch (error) {
      if (error instanceof MusicMetadataError && error.reason === 'rate_limited') {
        throw error;
      }
      return null;
    }
    if (response.status < 200 || response.status >= 300) {
      return null;
    }
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  /** Cover-art results are cached like MB responses — including "no art". */
  async function cachedFrontCoverUrl(url: string): Promise<string | null> {
    const cached = cache.get(url);
    const timestamp = now();
    if (cached && cached.expiresAt > timestamp) {
      return cached.value as string | null;
    }
    return shareInFlight(url, async () => {
      let body: unknown;
      try {
        body = await fetchCasaBestEffort(url);
      } catch {
        return null;
      }
      const coverUrl = body === null ? null : frontCoverUrl(body);
      cache.set(url, { expiresAt: now() + cacheTtlMs, value: coverUrl });
      return coverUrl;
    });
  }

  return {
    async searchArtists(query: string): Promise<MusicMetadataSearchHit[]> {
      const url = buildMbUrl(['artist'], { query: toSearchPhrase(query) });
      const body = await request(url, artistSearchSchema);
      return (body.artists ?? []).slice(0, SEARCH_PAGE_SIZE).map((hit) => ({
        artistMbid: hit.id,
        name: hit.name,
        disambiguation: toNullableString(hit.disambiguation),
        score: toNullableInt(hit.score),
      }));
    },

    async getArtist(artistMbid: string): Promise<MusicMetadata | null> {
      const url = buildMbUrl(['artist', toPathMbid(artistMbid, 'artist MBID')], {
        inc: 'release-groups',
      });
      const body = await request(url, artistSchema);
      return {
        artistMbid: body.id,
        name: body.name,
        sortName: toNullableString(body['sort-name']),
        disambiguation: toNullableString(body.disambiguation),
        type: toNullableString(body.type),
        country: toNullableString(body.country),
        beginDate: toNullableString(body['life-span']?.begin),
        releases: (body['release-groups'] ?? []).map((group) => ({
          releaseGroupId: group.id,
          title: group.title,
          disambiguation: toNullableString(group.disambiguation),
        })),
      };
    },

    async getAlbum(releaseGroupId: string): Promise<MusicAlbumMetadata | null> {
      const mbid = toPathMbid(releaseGroupId, 'release-group MBID');
      const url = buildMbUrl(['release-group', mbid], { inc: 'releases' });
      const body = await request(url, releaseGroupSchema);
      // Cover art is best-effort (documented above): a CASA miss or outage
      // degrades to null, never a failed lookup.
      const coverArtUrl = await cachedFrontCoverUrl(
        buildCasaUrl(['release-group', mbid]),
      );
      return {
        releaseGroupId: body.id,
        title: body.title,
        disambiguation: toNullableString(body.disambiguation),
        firstReleaseYear: toYear(body['first-release-date']),
        coverArtUrl,
        releases: (body.releases ?? []).map((release) => ({
          releaseMbid: release.id,
          title: release.title,
          disambiguation: toNullableString(release.disambiguation),
          date: toNullableString(release.date),
          country: toNullableString(release.country),
        })),
      };
    },

    async getRelease(releaseMbid: string): Promise<MusicReleaseMetadata | null> {
      const url = buildMbUrl(['release', toPathMbid(releaseMbid, 'release MBID')], {
        inc: 'recordings',
      });
      const body = await request(url, releaseSchema);
      return {
        releaseMbid: body.id,
        title: body.title,
        date: toNullableString(body.date),
        country: toNullableString(body.country),
        media: (body.media ?? []).map((medium) => ({
          position: toNullableInt(medium.position),
          tracks: (medium.tracks ?? []).map((track) => ({
            // The recording-level key #160 attributes by — track.id is the
            // TRACK's MBID, a different entity; never conflate them.
            recordingMbid: toNullableString(track.recording?.id),
            // Empty string when MB provides no title — never invented.
            title: toNullableString(track.title) ?? '',
            position: toNullableInt(track.position),
            // Track length is often null under inc=recordings; the nested
            // recording's length is the same datum, not a guess.
            durationMs: toNullableInt(track.length) ?? toNullableInt(track.recording?.length),
            artistCredit: creditNames(track['artist-credit']),
          })),
        })),
      };
    },
  };
}

/** Maps a thrown fetch error to a static reason code (mirrors the movies client). */
export function classifyFetchError(error: unknown): 'timeout' | 'unreachable' {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return 'timeout';
  }
  return 'unreachable';
}