import { createHash } from 'node:crypto';
import {
  classifyFetchError,
  jellyfinAuthHeaders,
  PROBE_TIMEOUT_MS,
  type HttpFetch,
} from '../media-servers/clients.js';
import {
  asNumber,
  asString,
  LibraryFetchError,
  toList,
  type DiscoveredItem,
  type DiscoveredLibrary,
} from './types.js';

/**
 * .NET epoch (0001-01-01T00:00:00Z) expressed in 100ns ticks: the classic
 * Unix offset of 62135596800 seconds × 10^7 ticks/second.
 */
const DOTNET_EPOCH_TICKS = 621_355_968_000_000_000;
const ITEM_PAGE_SIZE = 500;
/** Runaway guard: ~1M items across pages before the walk gives up. */
const MAX_PAGES = 2_000;

/** Provider ids are stored scheme-form; earlier entries win when several exist. */
const PROVIDER_PRECEDENCE = ['Imdb', 'Tvdb', 'Tmdb'] as const;

/**
 * Converts Jellyfin .NET ticks (100ns since year 1) to a Date.
 *
 * Tick magnitudes (~6.4e17) exceed Number.MAX_SAFE_INTEGER, so the inbound
 * double-precision form loses resolution below ~12.8µs — irrelevant for sync
 * cursors, which is why inbound conversion stays in Number. Outbound
 * conversion (msToJellyfinTicks) uses BigInt to stay exact.
 */
export function jellyfinTicksToMs(ticks: number | string | null | undefined): Date | null {
  if (ticks === null || ticks === undefined || ticks === '') {
    return null;
  }
  const value = typeof ticks === 'string' ? Number(ticks) : ticks;
  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }
  return new Date(Math.round((value - DOTNET_EPOCH_TICKS) / 10_000));
}

export function msToJellyfinTicks(date: Date): string {
  return (BigInt(date.getTime()) * 10_000n + BigInt(DOTNET_EPOCH_TICKS)).toString();
}

/**
 * Jellyfin reports dates in two forms (issue #97): .NET ticks on 10.x, and
 * ISO-8601 strings on 12.x — verified against a live 12.4 during #97, where
 * a requested DateCreated arrives as "2022-11-21T11:40:14.0000000Z".
 * Pure-digit strings stay on the ticks path; everything else parses as ISO.
 */
export function jellyfinDateToMs(value: unknown): Date | null {
  if (typeof value === 'string' && !/^\d+$/.test(value)) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return jellyfinTicksToMs(asTicks(value));
}

/**
 * Canonical provider-id fingerprint fragment: sorted keys so a dict-order
 * difference never reads as an edit. Non-string values are dropped, matching
 * jellyfinGuid's asString semantics (12.x serves provider ids as strings).
 */
function canonicalProviderIds(providerIds: unknown): string | null {
  if (typeof providerIds !== 'object' || providerIds === null) {
    return null;
  }
  const record = providerIds as Record<string, unknown>;
  const entries = Object.entries(record)
    .map(([key, value]) => [key, asString(value)] as const)
    .filter(([, value]) => value !== null)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return entries.length > 0 ? JSON.stringify(entries) : null;
}

/**
 * Fingerprint of the listing fields Jellyfin 12.x still serves (issue #97):
 * 12.x dropped DateModified from every surface — /Items listings, item
 * details, and the /Library/Media/Updated delta — so the only way to notice
 * an edit is to compare what the listing does report. Any change to the
 * hashed fields (rename, file move, re-add, re-number, runtime) produces a new key;
 * purely cosmetic server-side edits that touch none of them stay invisible,
 * which is the accepted limitation versus 10.x's DateModified.
 *
 * Provider ids join the fingerprint (found during live verification of
 * #144): a metadata refresh that adds or changes ids must rewrite the row —
 * and the one-time key change backfills providerIds onto rows synced before
 * the walk requested the field, then settles.
 *
 * The runtime joins it for the same reason (issue #298): Jellyfin can list
 * an item before probing its media, and the runtime that arrives later may
 * be the only field that changes.
 */
export function jellyfinItemChangeKey(record: JellyfinItemJson): string | null {
  const [firstPath] = toList(record.Path).map((path) => asString(path));
  const imageTags =
    typeof record.ImageTags === 'object' && record.ImageTags !== null
      ? (record.ImageTags as Record<string, unknown>)
      : undefined;
  const key = JSON.stringify([
    asString(record.Name),
    firstPath ?? null,
    asNumber(record.ProductionYear),
    asNumber(record.ParentIndexNumber),
    asNumber(record.IndexNumber),
    asNumber(record.IndexNumberEnd),
    asString(record.SeriesName),
    typeof record.DateCreated === 'string' || typeof record.DateCreated === 'number'
      ? record.DateCreated
      : null,
    typeof imageTags?.Primary === 'string' ? imageTags.Primary : null,
    canonicalProviderIds(record.ProviderIds),
    asNumber(record.RunTimeTicks),
  ]);
  return createHash('sha256').update(key).digest('hex');
}

interface JellyfinVirtualFolderJson {
  Name?: unknown;
  CollectionType?: unknown;
  ItemId?: unknown;
  Locations?: unknown;
}

interface JellyfinItemsPageJson {
  Items?: unknown;
  TotalRecordCount?: unknown;
}

interface JellyfinItemJson {
  Id?: unknown;
  Name?: unknown;
  Type?: unknown;
  SortName?: unknown;
  DateCreated?: unknown;
  DateModified?: unknown;
  ProductionYear?: unknown;
  RunTimeTicks?: unknown;
  CommunityRating?: unknown;
  ProviderIds?: unknown;
  ImageTags?: unknown;
  // TV episode fields (issue #86).
  Path?: unknown;
  ParentIndexNumber?: unknown;
  IndexNumber?: unknown;
  IndexNumberEnd?: unknown;
  SeriesName?: unknown;
}

function asTicks(value: unknown): number | string | null {
  if (typeof value === 'number' || typeof value === 'string') {
    return value;
  }
  return null;
}

async function jellyfinGet(
  baseUrl: string,
  token: string,
  path: string,
  fetchImpl: HttpFetch,
): Promise<unknown> {
  let res;
  try {
    res = await fetchImpl(`${baseUrl}${path}`, {
      headers: jellyfinAuthHeaders(token),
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
    return await res.json();
  } catch {
    throw new LibraryFetchError('malformed_payload');
  }
}

const JELLYFIN_SCAN_QUERY =
  '?Recursive=true&metadataRefreshMode=Default&imageRefreshMode=Default';

/**
 * Asks Jellyfin to rescan one library section (#294): POST
 * /Items/{id}/Refresh — the section's item id is the virtual-folder ItemId
 * the walker stores as externalId. Both refresh modes must be sent: they
 * default to None, which adds a new file to the library but skips the
 * metadata providers, so the item would arrive without the provider ids
 * the module imports match on. Default only fills in what is missing.
 *
 * Verified against a live 12.4 server (the scan, not the modes): a newly
 * placed file was discovered within 10 s, while the server's own
 * LibraryMonitor had not noticed it over a minute later. The whole-server
 * POST /Library/Refresh exists (204) but rescans every library.
 */
export async function refreshJellyfinLibrary(
  baseUrl: string,
  sectionId: string,
  token: string,
  fetchImpl: HttpFetch,
): Promise<void> {
  let res;
  try {
    res = await fetchImpl(
      `${baseUrl}/Items/${encodeURIComponent(sectionId)}/Refresh${JELLYFIN_SCAN_QUERY}`,
      {
        method: 'POST',
        headers: jellyfinAuthHeaders(token),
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

function jellyfinGuid(providerIds: unknown): string | null {
  if (typeof providerIds !== 'object' || providerIds === null) {
    return null;
  }
  const record = providerIds as Record<string, unknown>;
  for (const provider of PROVIDER_PRECEDENCE) {
    const value = asString(record[provider]); // eslint-disable-line security/detect-object-injection -- fixed provider-name list, not user input
    if (value !== null) {
      return `${provider.toLowerCase()}://${value}`;
    }
  }
  return null;
}

function mapJellyfinItem(raw: unknown): DiscoveredItem | null {
  const record = (typeof raw === 'object' && raw !== null ? raw : {}) as JellyfinItemJson;
  const externalId = asString(record.Id);
  const title = asString(record.Name);
  if (!externalId || !title) {
    return null;
  }
  const details: Record<string, unknown> = {};
  const runTicks = asNumber(record.RunTimeTicks);
  if (runTicks !== null) {
    details.runTicks = runTicks;
  }
  const communityRating = asNumber(record.CommunityRating);
  if (communityRating !== null) {
    details.communityRating = communityRating;
  }
  if (typeof record.ProviderIds === 'object' && record.ProviderIds !== null) {
    details.providerIds = record.ProviderIds;
  }
  // TV episode fields (issue #86): file location (first of several), season
  // and episode numbering, and the parent series name. Omitted when absent.
  const [firstPath] = toList(record.Path).map((path) => asString(path));
  if (firstPath !== undefined && firstPath !== null) {
    details.filePath = firstPath;
  }
  const parentIndexNumber = asNumber(record.ParentIndexNumber);
  if (parentIndexNumber !== null) {
    details.seasonNumber = parentIndexNumber;
  }
  const indexNumber = asNumber(record.IndexNumber);
  if (indexNumber !== null) {
    details.episodeNumber = indexNumber;
  }
  const indexNumberEnd = asNumber(record.IndexNumberEnd);
  if (indexNumber !== null && indexNumberEnd !== null && indexNumberEnd > indexNumber) {
    details.episodeNumberEnd = indexNumberEnd;
  }
  const seriesName = asString(record.SeriesName);
  if (seriesName !== null) {
    details.seriesTitle = seriesName;
  }
  const imageTags =
    typeof record.ImageTags === 'object' && record.ImageTags !== null
      ? (record.ImageTags as Record<string, unknown>)
      : undefined;
  return {
    externalId,
    title,
    sortTitle: asString(record.SortName),
    contentType: (asString(record.Type) ?? 'unknown').toLowerCase(),
    year: asNumber(record.ProductionYear),
    guid: jellyfinGuid(record.ProviderIds),
    thumbKey: asString(imageTags?.Primary),
    // 12.x serves DateCreated as ISO-8601, 10.x as ticks — both parse (#97).
    addedAt: jellyfinDateToMs(record.DateCreated),
    // Absent on 12.x entirely; the change key carries edits there instead.
    updatedAt: jellyfinTicksToMs(asTicks(record.DateModified)),
    changeKey: jellyfinItemChangeKey(record),
    details: Object.keys(details).length > 0 ? details : null,
  };
}

/** Lists the server's virtual folders (libraries) via /Library/VirtualFolders. */
export async function fetchJellyfinLibraries(
  baseUrl: string,
  token: string,
  fetchImpl: HttpFetch,
): Promise<DiscoveredLibrary[]> {
  const body = await jellyfinGet(baseUrl, token, '/Library/VirtualFolders', fetchImpl);
  const libraries: DiscoveredLibrary[] = [];
  for (const raw of toList(body)) {
    const record = (typeof raw === 'object' && raw !== null ? raw : {}) as JellyfinVirtualFolderJson;
    const name = asString(record.Name);
    const collectionType = asString(record.CollectionType);
    if (!name || !collectionType) {
      continue;
    }
    // ItemId is stable across folder renames; the name is the fallback for
    // servers that omit it.
    const externalId = asString(record.ItemId) ?? `name:${name}`;
    const locations = toList(record.Locations)
      .map((location) => asString(location))
      .filter((location): location is string => location !== null);
    libraries.push({
      externalId,
      contentType: collectionType.toLowerCase(),
      name,
      path: locations.length > 0 ? locations.join('|') : null,
    });
  }
  return libraries;
}

/**
 * Pages through every item under a virtual folder via /Items and maps them
 * to the normalized shape. Stops on a short page or when TotalRecordCount is
 * reached; MAX_PAGES guards against a lying server.
 */
export async function walkJellyfinItems(
  baseUrl: string,
  token: string,
  parentId: string,
  fetchImpl: HttpFetch,
): Promise<DiscoveredItem[]> {
  const items: DiscoveredItem[] = [];
  let startIndex = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    // Jellyfin 12.x omits Path from /Items listing payloads unless Fields=Path
    // is requested — verified against a live 12.4 during #25 verification,
    // where filePath never populated without it. DateCreated joins the request
    // for the same reason on 12.x (#97): it is requestable there, DateModified
    // is not, and added_at must not silently go null on new servers.
    // ProviderIds is requestable-only on 12.x too (verified against 12.4
    // during #144 verification): without it details.providerIds never
    // populates and the import engines' provider-id attribution silently
    // never fires.
    const path =
      `/Items?ParentId=${encodeURIComponent(parentId)}&Recursive=true` +
      `&StartIndex=${startIndex}&Limit=${ITEM_PAGE_SIZE}` +
      `&Fields=Path,DateCreated,ProviderIds`;
    const body = (await jellyfinGet(baseUrl, token, path, fetchImpl)) as JellyfinItemsPageJson | null;
    const pageItems = toList(body?.Items);
    for (const raw of pageItems) {
      const mapped = mapJellyfinItem(raw);
      if (mapped) {
        items.push(mapped);
      }
    }
    const total = asNumber(body?.TotalRecordCount);
    if (pageItems.length === 0 || (total !== null && items.length >= total)) {
      break;
    }
    startIndex += pageItems.length;
  }
  return items;
}