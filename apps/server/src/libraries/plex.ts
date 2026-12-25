import { XMLParser } from 'fast-xml-parser';
import {
  classifyFetchError,
  PROBE_TIMEOUT_MS,
  type HttpFetch,
} from '../media-servers/clients.js';
import {
  asNumeric,
  asString,
  LibraryFetchError,
  toList,
  type DiscoveredItem,
  type DiscoveredLibrary,
} from './types.js';

const ITEM_PAGE_SIZE = 100;
/** Runaway guard: ~200k items across pages before the walk gives up. */
const MAX_PAGES = 2_000;

/**
 * The item levels each mapped section type is walked at, as the numeric
 * codes /library/sections/:key/all documents (issue #275). An unfiltered
 * section listing returns the section's top level only — movies as
 * <Video>, shows and albums as <Directory>, tracks as <Track> — but the
 * import engines consume leaves, and music additionally needs the
 * artist/album container items its artwork links attach to. The documented
 * type filter asks Plex for a level directly: 1 movies, 4 episodes — the
 * codes seerr's production client uses — and for music sections 8 artists
 * / 9 albums / 10 tracks (the Plex API docs' PUT examples).
 */
const PLEX_SECTION_ITEM_TYPES: Record<string, number[]> = {
  movie: [1],
  show: [4],
  artist: [8, 9, 10],
};

/**
 * The item-type vocabulary the module import stores filter media_items on
 * ('movie', 'episode', 'audio', 'musicartist', 'musicalbum' — the names the
 * Jellyfin walker's Type values already lower to). Plex reports an item's
 * type as a name on the documented XML ("movie"); the numeric codes also
 * appear on some surfaces, so both normalize to the module vocabulary
 * (issue #275). A Map, not an object literal, so a crafted type value
 * cannot reach Object.prototype (the mapping.ts convention).
 */
const PLEX_ITEM_CONTENT_TYPES = new Map<string, string>([
  ['1', 'movie'],
  ['movie', 'movie'],
  ['2', 'show'],
  ['show', 'show'],
  ['4', 'episode'],
  ['episode', 'episode'],
  ['8', 'musicartist'],
  ['artist', 'musicartist'],
  ['9', 'musicalbum'],
  ['album', 'musicalbum'],
  ['10', 'audio'],
  ['track', 'audio'],
]);

/**
 * Item-type attribute → media_items vocabulary. Unknown values pass through
 * lowercased (the sync engine maps them to no module and skips them); a
 * missing type is 'unknown' for the same reason.
 */
function plexItemContentType(raw: unknown): string {
  const value = asString(raw);
  if (value === null) {
    return 'unknown';
  }
  const lowered = value.toLowerCase();
  return PLEX_ITEM_CONTENT_TYPES.get(lowered) ?? lowered;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  // Attributes stay strings: Plex ids (key="1", ratingKey="12") are numeric
  // strings, and coercing them would corrupt ids. Numeric fields convert
  // explicitly via asNumeric.
  parseAttributeValue: false,
  parseTagValue: true,
  // Plex escapes apostrophes and other characters as numeric references
  // ("Schindler&#39;s List"), which the parser only decodes with this on.
  // Undecoded, they would end up in titles and file paths.
  htmlEntities: true,
});

interface PlexNode {
  [key: string]: unknown;
}

function asNode(raw: unknown): PlexNode {
  return typeof raw === 'object' && raw !== null ? (raw as PlexNode) : {};
}

/** Plex reports epoch seconds; 0/empty/invalid means "unknown". */
function plexEpochToSeconds(value: unknown): Date | null {
  const numeric = asNumeric(value);
  if (numeric === null || numeric <= 0) {
    return null;
  }
  return new Date(numeric * 1000);
}

async function plexGetText(
  baseUrl: string,
  token: string,
  path: string,
  fetchImpl: HttpFetch,
): Promise<string> {
  let res;
  try {
    res = await fetchImpl(`${baseUrl}${path}`, {
      headers: { 'X-Plex-Token': token },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
  } catch (error) {
    throw new LibraryFetchError(classifyFetchError(error).message ?? 'unreachable');
  }
  if (res.status === 401 || res.status === 403) {
    throw new LibraryFetchError('unauthorized');
  }
  if (res.status < 200 || res.status >= 300) {
    throw new LibraryFetchError(`unexpected_status_${res.status}`);
  }
  try {
    return await res.text();
  } catch {
    throw new LibraryFetchError('malformed_payload');
  }
}

/**
 * Asks Plex to rescan one library section (#294): POST
 * /library/sections/{key}/refresh — the section-scoped scan the Plex API
 * documents. The import pipeline calls this after placing files, so the
 * section is current by the time the next sync walks it instead of waiting
 * for the server's own scan schedule. The section key is the library row's
 * externalId (the section's Plex key).
 */
export async function refreshPlexLibrary(
  baseUrl: string,
  sectionKey: string,
  token: string,
  fetchImpl: HttpFetch,
): Promise<void> {
  let res;
  try {
    res = await fetchImpl(
      `${baseUrl}/library/sections/${encodeURIComponent(sectionKey)}/refresh`,
      {
        method: 'POST',
        headers: { 'X-Plex-Token': token },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      },
    );
  } catch (error) {
    throw new LibraryFetchError(classifyFetchError(error).message ?? 'unreachable');
  }
  if (res.status === 401 || res.status === 403) {
    throw new LibraryFetchError('unauthorized');
  }
  if (res.status < 200 || res.status >= 300) {
    throw new LibraryFetchError(`unexpected_status_${res.status}`);
  }
}

function parsePlexXml(payload: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = xmlParser.parse(payload);
  } catch {
    throw new LibraryFetchError('malformed_payload');
  }
  const root = asNode(parsed);
  if (!('MediaContainer' in root)) {
    throw new LibraryFetchError('malformed_payload');
  }
  return asNode(root.MediaContainer);
}

function mapPlexMetadata(raw: unknown): DiscoveredItem | null {
  const attrs = asNode(raw);
  const externalId = asString(attrs['@_ratingKey']);
  const title = asString(attrs['@_title']);
  if (!externalId || !title) {
    return null;
  }
  const details: Record<string, unknown> = {};
  const originallyAvailableAt = asString(attrs['@_originallyAvailableAt']);
  if (originallyAvailableAt !== null) {
    details.originallyAvailableAt = originallyAvailableAt;
  }
  // TV episode fields (issue #86): file location from the first Media/Part,
  // plus the numbering and series-linkage attributes. Omitted when absent —
  // movies simply don't carry them.
  const media = asNode(toList(attrs['Media'])[0]);
  const partFile = asString(asNode(toList(media['Part'])[0])['@_file']);
  if (partFile !== null) {
    details.filePath = partFile;
  }
  const parentIndex = asNumeric(attrs['@_parentIndex']);
  if (parentIndex !== null) {
    details.seasonNumber = parentIndex;
  }
  const episodeIndex = asNumeric(attrs['@_index']);
  if (episodeIndex !== null) {
    details.episodeNumber = episodeIndex;
  }
  const grandparentTitle = asString(attrs['@_grandparentTitle']);
  if (grandparentTitle !== null) {
    details.seriesTitle = grandparentTitle;
  }
  const grandparentRatingKey = asString(attrs['@_grandparentRatingKey']);
  if (grandparentRatingKey !== null) {
    details.seriesRatingKey = grandparentRatingKey;
  }
  return {
    externalId,
    title,
    sortTitle: asString(attrs['@_titleSort']),
    // Plex reports the type as a documented name or a numeric code; both
    // normalize to the module vocabulary (issue #275).
    contentType: plexItemContentType(attrs['@_type']),
    year: asNumeric(attrs['@_year']),
    // Plex guids are scheme-form already ("plex://movie/...", "imdb://tt...").
    guid: asString(attrs['@_guid']),
    thumbKey: asString(attrs['@_thumb']),
    addedAt: plexEpochToSeconds(attrs['@_addedAt']),
    updatedAt: plexEpochToSeconds(attrs['@_updatedAt']),
    // Plex always reports an mtime; the fingerprint path is Jellyfin-12.x
    // only (issue #97).
    changeKey: null,
    details: Object.keys(details).length > 0 ? details : null,
  };
}

/** Lists the server's library sections via /library/sections. */
export async function fetchPlexLibraries(
  baseUrl: string,
  token: string,
  fetchImpl: HttpFetch,
): Promise<DiscoveredLibrary[]> {
  const xml = await plexGetText(baseUrl, token, '/library/sections', fetchImpl);
  const container = parsePlexXml(xml);
  const libraries: DiscoveredLibrary[] = [];
  // A single <Directory> parses to an object, not an array — toList normalizes.
  for (const raw of toList(container.Directory)) {
    const node = asNode(raw);
    const externalId = asString(node['@_key']) ?? asString(node['@_id']);
    const contentType = asString(node['@_type']);
    const name = asString(node['@_title']);
    if (!externalId || !contentType || !name) {
      continue;
    }
    const location = asString(asNode(toList(node.Location)[0])['@_path']);
    libraries.push({ externalId, contentType, name, path: location });
  }
  return libraries;
}

/**
 * Pages through every item a section's module consumes via
 * /library/sections/:key/all with X-Plex-Container-Start/Size and the
 * documented type filter (issue #275). Plex has no documented delta filter,
 * so this is always a full pass; the sync engine (issue #63) upserts only
 * changed rows against it. Each requested type is walked as its own
 * pagination loop: the stop condition compares that pass's received count
 * against the pass's totalSize, and MAX_PAGES bounds every pass.
 */
export async function walkPlexItems(
  baseUrl: string,
  sectionKey: string,
  sectionContentType: string,
  token: string,
  fetchImpl: HttpFetch,
): Promise<DiscoveredItem[]> {
  const items: DiscoveredItem[] = [];
  // The sync engine only walks sections mapped to a module; an unmapped or
  // unexpected section type still gets one unfiltered pass rather than a
  // silent empty walk — issue #275 was exactly that silence.
  const types: Array<number | undefined> =
    PLEX_SECTION_ITEM_TYPES[sectionContentType] ?? [undefined];
  for (const type of types) {
    let start = 0;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query =
        type === undefined
          ? `?X-Plex-Container-Start=${start}&X-Plex-Container-Size=${ITEM_PAGE_SIZE}`
          : `?type=${type}&X-Plex-Container-Start=${start}&X-Plex-Container-Size=${ITEM_PAGE_SIZE}`;
      const path = `/library/sections/${encodeURIComponent(sectionKey)}/all${query}`;
      const xml = await plexGetText(baseUrl, token, path, fetchImpl);
      const container = parsePlexXml(xml);
      // Real Plex answers item listings with <Video>, <Directory> and
      // <Track> elements carrying their attributes directly (issue #275) —
      // not the <Metadata> shape Jellyfin serves, which parsed as empty.
      const pageNodes = [
        ...toList(container.Video),
        ...toList(container.Directory),
        ...toList(container.Track),
      ];
      for (const raw of pageNodes) {
        const mapped = mapPlexMetadata(raw);
        if (mapped) {
          items.push(mapped);
        }
      }
      const totalSize = asNumeric(container['@_totalSize']);
      if (
        pageNodes.length === 0 ||
        (totalSize !== null && start + pageNodes.length >= totalSize)
      ) {
        break;
      }
      start += pageNodes.length;
    }
  }
  return items;
}