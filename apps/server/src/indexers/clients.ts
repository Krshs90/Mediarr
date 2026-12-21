/**
 * Torznab & Newznab protocol clients (issue #77).
 *
 * Both protocols speak the same wire format — GET {base}/api?t=search with
 * an apikey parameter, answering an RSS 2.0 feed — so one request builder
 * and one feed parser serve both; the exported pair exists because the
 * protocol contract (and any future per-protocol divergence) is per
 * protocol. Every failure maps to a static reason code — response bodies,
 * URLs and credentials never flow into messages, mirroring
 * media-servers/clients.ts. `fetchImpl` is injectable so the tests run
 * against recorded fixtures, never a live indexer.
 *
 * The wire primitives (fetchFeed, parseRssItems and the coercing helpers)
 * are exported for the rss provider (#243, M17 slice C), which speaks raw
 * feeds instead of the api?t= core but shares the parser configuration,
 * the structure check and the static-code vocabulary.
 */
import { XMLParser } from 'fast-xml-parser';
import type { IndexerRelease } from '@mediarr/shared';
import {
  classifyFetchError,
  PROBE_TIMEOUT_MS,
  type HttpFetch,
} from '../media-servers/clients.js';

/**
 * Static reason codes: invalid_api_key (401/403 on a keyed indexer),
 * access_denied (401/403 on a keyless indexer — #240), rate_limited (429),
 * malformed_feed (unparseable RSS, missing channel, unreadable body),
 * timeout, unreachable, unexpected_status_<n>.
 */
export class IndexerClientError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'IndexerClientError';
  }
}

export interface IndexerSearchRequest {
  /** Normalized indexer base URL (normalizeIndexerUrl in service.ts). */
  baseUrl: string;
  /** Decrypted API key — the search service (#78) decrypts it; the client
   * never sees ciphertext. Absent for public indexers that authenticate
   * nothing (#238); no apikey parameter is then sent. */
  apiKey?: string;
  /** Configured category ids, sent as the comma-joined `cat` parameter. */
  categories: number[];
  /** Raw search query; URL-encoded by the client. */
  query: string;
  /** Result cap; advisory `limit` parameter plus a client-side slice. */
  limit?: number;
  /**
   * Built-in scraper definition id (M17 slice D, #244) — consumed by the
   * scraper provider only; torznab/newznab/rss ignore it.
   */
  definition?: string;
  /**
   * The media module id the search is for ('tv', …) — consumed by the
   * scraper provider's per-media-type category mapping only; the other
   * providers get category ids instead (#78's gate runs upstream).
   */
  mediaType?: string;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  // Attributes stay strings (feed values like length="123" coerce
  // explicitly); tag values parse numerically where they are numeric.
  parseAttributeValue: false,
  parseTagValue: true,
});

export type XmlRecord = Record<string, unknown>;

export function asRecord(value: unknown): XmlRecord {
  return typeof value === 'object' && value !== null ? (value as XmlRecord) : {};
}

/** Feed values arrive as strings or parsed numbers — coerce, never guess. */
export function asString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Sizes and counts are non-negative integers; anything else is null. */
export function asNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) {
    return null;
  }
  const num = Number(value.trim());
  return Number.isSafeInteger(num) ? num : null;
}

/** First candidate that parses wins — feeds carry values as child or attr. */
export function firstNumber(...candidates: (unknown | undefined)[]): number | null {
  for (const candidate of candidates) {
    const parsed = asNonNegativeInt(candidate);
    if (parsed !== null) {
      return parsed;
    }
  }
  return null;
}

/**
 * Torznab/Newznab endpoints live at {base}/api. Bases that already end in
 * /api (Jackett-style) are used as-is so the path is never doubled.
 */
function apiUrl(baseUrl: string): string {
  return baseUrl.endsWith('/api') ? baseUrl : `${baseUrl}/api`;
}

function buildSearchUrl(request: IndexerSearchRequest): string {
  const params = new URLSearchParams({
    t: 'search',
    q: request.query,
  });
  if (request.apiKey !== undefined) {
    params.set('apikey', request.apiKey);
  }
  if (request.categories.length > 0) {
    params.set('cat', request.categories.join(','));
  }
  if (request.limit !== undefined) {
    params.set('limit', String(request.limit));
  }
  // Extended attributes (seeders/peers/...) are opt-in on some Torznab
  // implementations; unknown parameters are ignored by the rest.
  params.set('extended', '1');
  return `${apiUrl(request.baseUrl)}?${params.toString()}`;
}

/**
 * The shared wire fetch: timeout, the status→static-code mapping (#240's
 * keyed/keyless 401/403 split included) and the body read. Reused by the
 * rss provider (#243), which fetches feed URLs verbatim, and the scraper
 * provider (#244), which adds its browser-like baseline headers.
 */
export async function fetchFeed(
  url: string,
  fetchImpl: HttpFetch,
  hasKey: boolean,
  /** Extra request headers — only the scraper provider (#244) sends any. */
  headers?: Record<string, string>,
): Promise<string> {
  let res;
  try {
    res = await fetchImpl(url, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      ...(headers !== undefined ? { headers } : {}),
    });
  } catch (error) {
    // A composed fetch (the solver wrapper, #245) throws IndexerClientError
    // with its own static codes — those pass through instead of being
    // remapped to the network codes below.
    if (error instanceof IndexerClientError) {
      throw error;
    }
    throw new IndexerClientError(classifyFetchError(error).message ?? 'unreachable');
  }
  if (res.status === 401 || res.status === 403) {
    // A keyed indexer that rejects here has an invalid key; a keyless one
    // (#238) has no key to be invalid — it simply refuses anonymous
    // requests (#240): bot protection, geo block, or a missing key.
    throw new IndexerClientError(hasKey ? 'invalid_api_key' : 'access_denied');
  }
  if (res.status === 429) {
    throw new IndexerClientError('rate_limited');
  }
  if (res.status < 200 || res.status >= 300) {
    throw new IndexerClientError(`unexpected_status_${res.status}`);
  }
  try {
    return await res.text();
  } catch {
    throw new IndexerClientError('malformed_feed');
  }
}

/**
 * Collects <torznab:attr>/<newznab:attr> name-value pairs regardless of the
 * namespace prefix, keyed by lowercased name. Bare <attr> elements (the
 * shape raw rss feeds that echo torznab data carry) resolve too.
 */
export function attrMap(item: XmlRecord): Map<string, string> {
  const attrs = new Map<string, string>();
  const push = (entry: unknown): void => {
    const record = asRecord(entry);
    const name = asString(record['@_name'])?.toLowerCase();
    const value = asString(record['@_value']);
    if (name !== undefined && value !== null && !attrs.has(name)) {
      attrs.set(name, value);
    }
  };
  for (const [key, value] of Object.entries(item)) {
    if (key.slice(key.lastIndexOf(':') + 1) !== 'attr') {
      continue;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        push(entry);
      }
    } else {
      push(value);
    }
  }
  return attrs;
}

/**
 * The grabbable link: enclosure url (the .torrent/.nzb download), falling
 * back to a magnetUrl attribute, then the comments page. Items without any
 * of them can't be grabbed and are dropped.
 */
function downloadUrlOf(item: XmlRecord, attrs: Map<string, string>): string | null {
  const enclosure = asRecord(item['enclosure']);
  return asString(enclosure['@_url']) ?? attrs.get('magneturl') ?? asString(item['comments']);
}

function toItem(item: XmlRecord): IndexerRelease | null {
  const attrs = attrMap(item);
  const title = asString(item['title']);
  const downloadUrl = downloadUrlOf(item, attrs);
  if (title === null || downloadUrl === null) {
    return null;
  }
  const enclosure = asRecord(item['enclosure']);
  return {
    title,
    size: firstNumber(item['size'], enclosure['@_length']),
    seeders: asNonNegativeInt(attrs.get('seeders')),
    leechers: asNonNegativeInt(attrs.get('leechers')),
    downloadUrl,
    guid: asString(item['guid']),
    category: firstNumber(item['category'], attrs.get('category')),
  };
}

/**
 * Parses an RSS 2.0 document into its <item> records. fast-xml-parser is
 * lenient — it reconstructs structure from almost any input — so
 * "malformed" means structurally wrong: no <rss> root or no <channel>,
 * e.g. an HTML error page served with a 200. Shared with the rss provider
 * (#243), which maps the records with its own item shape.
 */
export function parseRssItems(xml: string): XmlRecord[] {
  let parsed: unknown;
  try {
    parsed = xmlParser.parse(xml);
  } catch {
    throw new IndexerClientError('malformed_feed');
  }
  const rss = asRecord(asRecord(parsed)['rss']);
  const channel = asRecord(rss['channel']);
  if (Object.keys(rss).length === 0 || Object.keys(channel).length === 0) {
    throw new IndexerClientError('malformed_feed');
  }
  const rawItems = channel['item'];
  const items: unknown[] = Array.isArray(rawItems)
    ? rawItems
    : rawItems === undefined
      ? []
      : [rawItems];
  return items.map((entry) => asRecord(entry));
}

function parseFeed(xml: string): IndexerRelease[] {
  return parseRssItems(xml)
    .map(toItem)
    .filter((release): release is IndexerRelease => release !== null);
}

async function search(
  request: IndexerSearchRequest,
  fetchImpl: HttpFetch,
): Promise<IndexerRelease[]> {
  const releases = parseFeed(
    await fetchFeed(buildSearchUrl(request), fetchImpl, request.apiKey !== undefined),
  );
  // The limit param is advisory — not every implementation honors it —
  // so the cap is also applied client-side.
  return request.limit === undefined ? releases : releases.slice(0, request.limit);
}

/** Torznab search (issue #77). */
export function searchTorznab(
  request: IndexerSearchRequest,
  fetchImpl: HttpFetch,
): Promise<IndexerRelease[]> {
  return search(request, fetchImpl);
}

/**
 * Newznab search (issue #77). Newznab and Torznab share the api?t= wire
 * format today; the pair of entry points keeps per-protocol divergence
 * (category vocabularies, endpoint quirks) a local change.
 */
export function searchNewznab(
  request: IndexerSearchRequest,
  fetchImpl: HttpFetch,
): Promise<IndexerRelease[]> {
  return search(request, fetchImpl);
}