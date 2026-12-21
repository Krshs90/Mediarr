/**
 * Scraper provider (M17 slice D, #244): definition-driven search for
 * HTML/JSON indexers — the site shape that used to require Jackett/
 * Prowlarr's per-site definitions. A site is a code-owned definition
 * (../definitions/): search-URL template, row/field mappings, pagination
 * budget and the optional per-media-type category mapping. The provider
 * never branches per site; slice F (#246) adds sites as definition files.
 *
 * HTML is parsed with linkedom — htmlparser2 underneath, as lenient about
 * broken markup as the wire parser, and its css-select 7 / css-what 8
 * tree keeps the dependency audit clean, which cheerio's css-what 6
 * chain does not (the #244 dependency decision, recorded in the PR).
 * Fetching goes through clients.ts' fetchFeed with a browser-like
 * baseline header set, so the status/timeout classification and the
 * injectable fetchImpl — slice E's solver-wrapper composition point —
 * stay in one place.
 *
 * The mapping contract carries two extraction seams for the curated
 * sites (slice F, #246): a field's `capture` regex lifts an identity
 * embedded in a larger string (an info hash inside a magnet href), and a
 * definition's `downloadUrlTemplate` expands a bare info hash into the
 * magnet the grab layer accepts (the apibay-style JSON API).
 */
import { parseHTML } from 'linkedom';
import type { IndexerRelease } from '@mediarr/shared';
import type { HttpFetch } from '../../media-servers/clients.js';
import {
  asNonNegativeInt,
  asString,
  fetchFeed,
  IndexerClientError,
  type IndexerSearchRequest,
} from '../clients.js';
import { SCRAPER_DEFINITIONS } from '../definitions/registry.js';
import type { ScraperDefinition, ScraperFieldMapping } from '../definitions/types.js';
import {
  indexerFailureCode,
  probeSearchRequest,
  type IndexerProvider,
} from './contract.js';

/**
 * The browser-like baseline headers (#244's request posture): static, no
 * per-row state. Slice E's FlareSolverr wrapper composes over fetchImpl
 * and can layer its own headers on top.
 */
const SCRAPER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

/**
 * Binary multipliers — torrent sites express sizes in KiB-family units
 * even when they write "GB", so the decimal reading would be the guess.
 */
const SIZE_UNITS: Record<string, number> = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
  tb: 1024 ** 4,
  kib: 1024,
  mib: 1024 ** 2,
  gib: 1024 ** 3,
  tib: 1024 ** 4,
};

/**
 * Size text → bytes: a raw number passes through, human text ("1.5 GB",
 * comma decimal separators normalized) parses with the binary multipliers.
 * Unparseable text stays null — the never-guess posture (#77).
 */
function sizeFromText(text: string | null): number | null {
  const raw = asNonNegativeInt(text);
  if (raw !== null) {
    return raw;
  }
  if (text === null) {
    return null;
  }
  // eslint-disable-next-line security/detect-unsafe-regex -- the optional fraction group is anchored to a literal [.,] separator, so backtracking stays linear
  const match = /^([\d]+(?:[.,]\d+)?)\s*(b|kb|mb|gb|tb|kib|mib|gib|tib)$/i.exec(text.trim());
  // The regex always captures both groups on a match; the undefined guard
  // exists for the type system, not for runtime.
  const captured = match === null ? undefined : match[1];
  const unitName = match === null ? undefined : match[2];
  if (captured === undefined || unitName === undefined) {
    return null;
  }
  const value = Number(captured.replace(',', '.'));
  const unit = SIZE_UNITS[unitName.toLowerCase()];
  if (!Number.isFinite(value) || unit === undefined) {
    return null;
  }
  const bytes = Math.round(value * unit);
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
}

/**
 * The downloadUrl template expansion (M17 slice F, #246): `{value}` is
 * replaced by the mapped (and captured, if declared) text. A definition
 * without a template passes the value through unchanged — and the result
 * still goes through resolveDownloadUrl, so a template cannot smuggle a
 * non-grabbable link past the gate.
 */
function expandDownloadUrl(definition: ScraperDefinition, value: string): string {
  return definition.downloadUrlTemplate === undefined
    ? value
    : definition.downloadUrlTemplate.replaceAll('{value}', value);
}

/**
 * The mapped href → a fetchable download URL: a magnet: URI passes
 * through; a relative http(s) href resolves against the page's base;
 * anything else (javascript:, data:, garbage) is refused — a row without
 * a download URL is dropped, exactly as in the wire protocols.
 */
function resolveDownloadUrl(href: string, baseUrl: string): string | null {
  const trimmed = href.trim();
  if (trimmed.startsWith('magnet:')) {
    return trimmed;
  }
  try {
    const url = new URL(trimmed, baseUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * The DOM surface the provider touches. linkedom's facade typings export
 * no usable element type, so the runtime shape — verified by the fixture
 * tests (querySelectorAll returns a plain array) — is declared here and
 * cast once at the parse boundary; the rest of the provider stays typed.
 */
interface PageElement {
  querySelector(selector: string): PageElement | null;
  getAttribute(name: string): string | null;
  textContent: string | null;
}

interface ParsedDocument {
  querySelectorAll(selector: string): PageElement[];
}

function parseRows(body: string, selector: string): PageElement[] {
  const { document } = parseHTML(body) as unknown as { document: ParsedDocument };
  return document.querySelectorAll(selector);
}

/**
 * The mapping's `capture` extraction (M17 slice F, #246): the first
 * capture group of the first match becomes the value; no match = null —
 * the never-guess posture (#77). The regex source comes from code-reviewed
 * definitions, never user input — the same trust level as the selectors
 * themselves; definition-declared captures stay linear.
 */
function capturedValue(mapping: ScraperFieldMapping, value: string | null): string | null {
  if (mapping.capture === undefined || value === null) {
    return value;
  }
  // eslint-disable-next-line security/detect-unsafe-regex -- definition-declared extraction regexes are code-reviewed and kept linear (#246)
  const match = new RegExp(mapping.capture).exec(value);
  return match === null ? null : (match[1] ?? null);
}

/** The html field's text (or attribute) within a row; absent = null. */
function fieldText(row: PageElement, mapping: ScraperFieldMapping | undefined): string | null {
  if (mapping === undefined) {
    return null;
  }
  const element = row.querySelector(mapping.selector);
  if (element === null) {
    return null;
  }
  return capturedValue(
    mapping,
    asString(mapping.attr !== undefined ? element.getAttribute(mapping.attr) : element.textContent),
  );
}

/** Seeder/leecher text: only a pure number maps ("1.2k" stays null). */
function countFromText(text: string | null): number | null {
  return asNonNegativeInt(text);
}

function htmlRowToRelease(
  row: PageElement,
  definition: ScraperDefinition,
  baseUrl: string,
): IndexerRelease | null {
  const title = fieldText(row, definition.fields.title);
  const href = fieldText(row, definition.fields.downloadUrl);
  if (title === null || href === null) {
    return null;
  }
  const downloadUrl = resolveDownloadUrl(expandDownloadUrl(definition, href), baseUrl);
  if (downloadUrl === null) {
    return null;
  }
  return {
    title,
    size: sizeFromText(fieldText(row, definition.fields.size)),
    seeders: countFromText(fieldText(row, definition.fields.seeders)),
    leechers: countFromText(fieldText(row, definition.fields.leechers)),
    downloadUrl,
    guid: fieldText(row, definition.fields.guid),
    // A scraped row carries no category vocabulary — the release category
    // stays null (never-guess); relevance comes from the definition.
    category: null,
  };
}

/** A json value by dot path; anything short of the value is undefined. */
function valueAtPath(source: unknown, path: string): unknown {
  let current = source;
  for (const part of path.split('.')) {
    if (typeof current !== 'object' || current === null) {
      return undefined;
    }
    // eslint-disable-next-line security/detect-object-injection -- the path comes from code-reviewed scraper definitions (itemsPath, field selectors), never from user input
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function jsonText(
  record: Record<string, unknown>,
  mapping: ScraperFieldMapping | undefined,
): string | null {
  return mapping === undefined
    ? null
    : capturedValue(mapping, asString(valueAtPath(record, mapping.selector)));
}

function jsonItemToRelease(
  item: unknown,
  definition: ScraperDefinition,
  baseUrl: string,
): IndexerRelease | null {
  if (typeof item !== 'object' || item === null) {
    return null;
  }
  const record = item as Record<string, unknown>;
  const title = jsonText(record, definition.fields.title);
  const href = jsonText(record, definition.fields.downloadUrl);
  if (title === null || href === null) {
    return null;
  }
  const downloadUrl = resolveDownloadUrl(expandDownloadUrl(definition, href), baseUrl);
  if (downloadUrl === null) {
    return null;
  }
  return {
    title,
    size: sizeFromText(jsonText(record, definition.fields.size)),
    seeders: countFromText(jsonText(record, definition.fields.seeders)),
    leechers: countFromText(jsonText(record, definition.fields.leechers)),
    downloadUrl,
    guid: jsonText(record, definition.fields.guid),
    category: null,
  };
}

/**
 * One fetched page → releases. A json page that is not parseable, or whose
 * itemsPath does not resolve to an array, is a static malformed_page —
 * the html equivalent never throws: linkedom is as lenient about broken
 * markup as the wire parser, so a structurally wrong page simply yields
 * zero rows (an empty page is the pagination stop signal, and a valid-
 * but-empty page is healthy — #79's posture).
 */
function parsePage(body: string, definition: ScraperDefinition, baseUrl: string): IndexerRelease[] {
  if (definition.format === 'json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new IndexerClientError('malformed_page');
    }
    const items =
      definition.itemsPath === undefined ? parsed : valueAtPath(parsed, definition.itemsPath);
    if (!Array.isArray(items)) {
      throw new IndexerClientError('malformed_page');
    }
    return items
      .map((item) => jsonItemToRelease(item, definition, baseUrl))
      .filter((release): release is IndexerRelease => release !== null);
  }
  return parseRows(body, definition.rowsSelector ?? '')
    .map((row) => htmlRowToRelease(row, definition, baseUrl))
    .filter((release): release is IndexerRelease => release !== null);
}

/**
 * The search URL: the definition's template against the row's stored
 * (normalized) base URL — {query} URL-encoded, {page} the current page,
 * {category} the site's value for the searched media type (empty when the
 * definition maps none). Definitions are code-reviewed, so the only
 * interpolated user input is the query string.
 */
function buildSearchUrl(
  definition: ScraperDefinition,
  request: IndexerSearchRequest,
  page: number,
): string {
  const category = definition.categories?.[request.mediaType ?? ''] ?? '';
  const path = definition.searchPath
    .replaceAll('{query}', encodeURIComponent(request.query))
    .replaceAll('{page}', String(page))
    .replaceAll('{category}', encodeURIComponent(String(category)));
  return `${request.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
}

async function searchPages(
  definition: ScraperDefinition,
  request: IndexerSearchRequest,
  fetchImpl: HttpFetch,
): Promise<IndexerRelease[]> {
  const maxRequests = definition.pagination?.maxRequests ?? 1;
  const paginates = definition.pagination !== undefined && definition.searchPath.includes('{page}');
  const releases: IndexerRelease[] = [];
  for (let page = 1; page <= maxRequests; page += 1) {
    const body = await fetchFeed(
      buildSearchUrl(definition, request, page),
      fetchImpl,
      request.apiKey !== undefined,
      SCRAPER_HEADERS,
    );
    const pageReleases = parsePage(body, definition, request.baseUrl);
    releases.push(...pageReleases);
    // Stop signals: an empty page ends pagination (a site with fewer
    // pages than the budget needs no next-link selector) and a
    // single-request definition never paginates. maxRequests is the hard
    // budget — pages that keep answering with rows stop at it (#244).
    if (!paginates || pageReleases.length === 0) {
      break;
    }
  }
  // The limit is a client-side slice here — the same posture as the rss
  // provider (#243); there is no advisory server parameter to honor.
  return request.limit === undefined ? releases : releases.slice(0, request.limit);
}

/**
 * The provider over a definition map. The factory seam exists so the
 * fixture tests can exercise the full search path — json mapping,
 * pagination, the request budget and the category mapping — with inline
 * definitions; production always runs over the built-in registry, and a
 * row whose definition no longer resolves (a corrupted row, or one
 * dropped by an upgrade) fails with a static code: no request is made
 * and no other indexer is affected.
 */
export function createScraperProvider(
  definitions: ReadonlyMap<string, ScraperDefinition> = SCRAPER_DEFINITIONS,
): IndexerProvider {
  function requireDefinition(id: string | undefined): ScraperDefinition {
    const definition = id === undefined ? undefined : definitions.get(id);
    if (definition === undefined) {
      throw new IndexerClientError('unknown_definition');
    }
    return definition;
  }

  return {
    protocol: 'scraper',
    // A scraper row carries no category vocabulary: relevance comes from
    // the definition — its per-media-type category mapping feeds the
    // search URL — so #78's intersection gate must not skip it, the same
    // posture as the rss provider (#243).
    categoryAware: false,
    async search(request, deps) {
      return searchPages(requireDefinition(request.definition), request, deps.fetchImpl);
    },
    async probe(config, deps) {
      try {
        // Probe = the first search page (#244): fetch and parse the page-1
        // URL for the health-probe query; a valid-but-empty page is healthy
        // (#79's posture). Expected failures resolve as static codes only.
        const definition = requireDefinition(config.definition);
        const body = await fetchFeed(
          buildSearchUrl(
            definition,
            { ...probeSearchRequest(config), definition: config.definition },
            1,
          ),
          deps.fetchImpl,
          config.apiKey !== undefined,
          SCRAPER_HEADERS,
        );
        parsePage(body, definition, config.baseUrl);
        return { ok: true };
      } catch (error) {
        return { ok: false, message: indexerFailureCode(error) };
      }
    },
  };
}

/** The production provider — over the built-in definition registry. */
export const scraperProvider: IndexerProvider = createScraperProvider();