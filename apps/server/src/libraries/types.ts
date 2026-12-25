/**
 * Normalized shapes the Plex/Jellyfin walkers produce. The sync engine
 * (issue #63) persists these; nothing here knows about Drizzle or HTTP.
 */
export interface DiscoveredLibrary {
  /** Server-stable id: Plex section key / Jellyfin virtual-folder id. */
  externalId: string;
  /** Raw server content type: 'movie', 'show', 'movies', 'tvshows', ... */
  contentType: string;
  name: string;
  /** Jellyfin folder locations joined; null for Plex. */
  path: string | null;
}

/**
 * `details` keys both walkers must agree on for TV episodes (issue #86), so
 * the TV import engine (#88) sees one shape regardless of server:
 *
 * - `filePath`: string — single file location (first of several)
 * - `seasonNumber`: number — episode's season
 * - `episodeNumber`: number — episode within the season
 * - `seriesTitle`: string — parent series name
 * - `seriesRatingKey`: string — Plex-only series grouping key
 * - `providerIds`: object — Jellyfin-only, passed through as-is
 *
 * Keys are omitted rather than null when the server doesn't report them.
 */
export interface DiscoveredItem {
  /** Plex ratingKey / Jellyfin item id. */
  externalId: string;
  title: string;
  sortTitle: string | null;
  contentType: string;
  year: number | null;
  /**
   * Scheme-form identifier as reported by the server ("imdb://tt0111161",
   * "plex://movie/..."); null when unknown.
   */
  guid: string | null;
  thumbKey: string | null;
  addedAt: Date | null;
  updatedAt: Date | null;
  /**
   * Fingerprint of the server-observable listing fields (issue #97): a hash
   * the sync engine compares when a server reports no mtime — Jellyfin 12.x
   * drops DateModified from every surface it serves. null when the walker
   * cannot fingerprint the item (Plex always reports an mtime instead).
   */
  changeKey: string | null;
  /** Server-specific payload subset that has no column of its own. */
  details: Record<string, unknown> | null;
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Accepts JSON numbers and numeric strings (XML attributes); null otherwise. */
export function asNumeric(value: unknown): number | null {
  const numeric = asNumber(value);
  if (numeric !== null) {
    return numeric;
  }
  if (typeof value === 'string' && value !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

/**
 * Walker failures carry static reason codes only (unauthorized, unreachable,
 * timeout, unexpected_status_<n>, malformed_payload, empty_listing) — never URLs, bodies or
 * credentials — so they can be stored in media_libraries.last_error safely.
 */
export class LibraryFetchError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'LibraryFetchError';
  }
}

/**
 * XML/JSON payloads collapse single-child collections to a bare object, so
 * every list access goes through here.
 */
export function toList<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}