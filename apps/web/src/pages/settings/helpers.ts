// Pure settings logic (issue #206) — extracted verbatim from the old
// monolithic Settings.tsx: error-text mappers, indexer-category parsing,
// the quality allow-list operations and the shared style classes.
// settings-helpers.test.ts covers these functions.
import { ApiError } from '../../lib/api';
import {
  BOOK_NAMING_FORMAT_MAX_LENGTH,
  BOOK_NAMING_PLACEHOLDERS,
  EPISODE_NAMING_FORMAT_MAX_LENGTH,
  EPISODE_NAMING_PLACEHOLDERS,
  MOVIE_NAMING_FORMAT_MAX_LENGTH,
  MOVIE_NAMING_PLACEHOLDERS,
  MUSIC_NAMING_FORMAT_MAX_LENGTH,
  MUSIC_NAMING_PLACEHOLDERS,
} from '@mediarr/shared';
import type {
  BookNamingFormatParse,
  BookQuality,
  DownloadClientHealth,
  DownloadClientTestResult,
  DownloadClientType,
  EpisodeNamingFormatParse,
  IndexerDto,
  IndexerHealth,
  IndexerProtocol,
  IndexerTestResult,
  MediaServerHealth,
  MediaServerTestResult,
  MediaServerType,
  MovieNamingFormatParse,
  MusicNamingFormatParse,
  MusicQuality,
  TvQuality,
} from '@mediarr/shared';

export const TYPE_LABEL: Record<MediaServerType, string> = { plex: 'Plex', jellyfin: 'Jellyfin' };

export function apiErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'credential_required':
        return 'A credential is required: a Plex token, or a Jellyfin API key (or username + password).';
      case 'invalid_credentials':
        return 'The media server rejected those credentials.';
      case 'credential_key_required':
        return 'Mediarr has no CREDENTIAL_KEY configured, so credentials cannot be stored.';
      case 'credential_exchange_failed':
        return 'Could not reach the media server to complete sign-in.';
      case 'invalid_request':
        return 'Check the name and URL — the URL must be a plain http(s) address.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

function probeMessageText(message: string | undefined): string {
  switch (message) {
    case 'unauthorized':
    case 'invalid_credentials':
      return 'Rejected: the token or credentials are not valid.';
    case 'unreachable':
      return 'Could not reach the server.';
    case 'timeout':
      return 'The server did not respond in time.';
    case 'unexpected_response':
      return 'The server returned an unexpected response.';
    default:
      return message?.startsWith('unexpected_status_')
        ? `The server returned HTTP ${message.replace('unexpected_status_', '')}.`
        : 'Connection failed.';
  }
}

/** Static sync reason codes that probeMessageText does not already cover. */
export function syncErrorText(code: string | null): string {
  switch (code) {
    case 'credential_required':
      return 'The media server has no stored credential.';
    case 'credential_key_required':
      return 'Mediarr has no CREDENTIAL_KEY configured, so credentials cannot be read.';
    case 'malformed_payload':
      return 'The media server returned an unexpected payload.';
    case 'empty_listing':
      return 'The media server listed this library as empty, so its items were kept. Check that its drive is mounted.';
    case 'not_found':
      return 'The library or its media server no longer exists.';
    case 'internal_error':
      return 'Internal error — check the server logs.';
    default:
      return probeMessageText(code ?? undefined);
  }
}

export const MODULE_LABEL: Record<string, string> = {
  tv: 'TV',
  movies: 'Movies',
  music: 'Music',
  books: 'Books',
  games: 'Games',
};

/** Maps the static user/password API codes to user-facing text. */
export function userErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'invalid_credentials':
        return 'Your current password is incorrect.';
      case 'username_conflict':
        return 'That username is already taken.';
      case 'last_admin':
        return 'This is the last admin account — make another user an admin first.';
      case 'cannot_delete_self':
        return 'You cannot delete your own account.';
      case 'invalid_request':
        return 'Check the inputs — usernames are 3-64 characters, passwords at least 8.';
      case 'not_found':
        return 'That user no longer exists.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/** Maps the static root-folder API codes to user-facing text. */
export function rootFolderErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'invalid_path':
        return 'The path must be absolute and free of "." and ".." segments — e.g. /media/tv.';
      case 'path_conflict':
        return 'Another root folder already uses that exact path.';
      case 'path_overlap':
        return 'That path overlaps an existing root folder — root folders must not contain each other.';
      case 'path_not_found':
        return 'That path does not exist on the Mediarr server — mount the folder into the container or correct the path. Mediarr never creates missing root folders.';
      case 'not_a_directory':
        return 'That path exists but is not a directory — a root folder must point at a directory.';
      case 'path_not_writable':
        return 'The Mediarr server cannot write to that path — check its ownership and permissions; imports create files inside it.';
      case 'path_unresponsive':
        return 'The Mediarr server got no answer from that path in time — check that the disk or network share behind it is online, then save again.';
      case 'invalid_request':
        return 'Check the module and path.';
      case 'not_found':
        return 'That root folder no longer exists.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

export function testResultText(result: MediaServerTestResult): string {
  if (result.ok) {
    const detail = [result.serverName, result.version].filter((part) => part !== undefined).join(' · ');
    return detail.length > 0 ? `Connected — ${detail}` : 'Connected';
  }
  return probeMessageText(result.message);
}

export function healthText(health: MediaServerHealth): string {
  if (!health.ok) {
    return `Unhealthy — ${probeMessageText(health.message)}`;
  }
  const detail = [health.serverName, health.version].filter((part) => part !== undefined).join(' · ');
  const when = new Date(health.checkedAt).toLocaleString();
  return detail.length > 0
    ? `Healthy — ${detail} · checked ${when}`
    : `Healthy · checked ${when}`;
}

export const INDEXER_PROTOCOL_LABEL: Record<IndexerProtocol, string> = {
  torznab: 'Torznab',
  newznab: 'Newznab',
  rss: 'RSS',
  scraper: 'Scraper',
};

/**
 * Maps the indexer probe codes (issue #79) to user-facing text. The shared
 * network codes delegate to the media-server probe mapper.
 */
export function indexerProbeMessageText(message: string | undefined): string {
  switch (message) {
    case 'invalid_api_key':
      return 'Rejected: the API key is not valid.';
    case 'access_denied':
      return 'The indexer rejected the request — it may require an API key, or it may block non-browser clients.';
    case 'rate_limited':
      return 'The indexer is rate limiting requests — try again later.';
    case 'malformed_feed':
      return 'The indexer answered with something that is not a feed — the API path is likely wrong.';
    case 'malformed_page':
      return 'The indexer answered with a page Mediarr could not parse.';
    case 'unknown_definition':
      return 'This indexer points at a site definition that is no longer built in — edit it and pick another.';
    case 'solver_unreachable':
      return 'The Cloudflare solver (FlareSolverr) could not be reached — check its URL under Infrastructure → Cloudflare solver.';
    case 'solver_error':
      return 'The Cloudflare solver (FlareSolverr) answered but could not load the page — check the solver logs.';
    case 'search_failed':
      return 'The health probe failed.';
    default:
      return probeMessageText(message);
  }
}

/** Maps the static indexer API codes to user-facing text (issue #80). */
export function indexerErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'name_conflict':
        return 'Another indexer already uses that name.';
      case 'credential_key_required':
        return 'Mediarr has no CREDENTIAL_KEY configured, so API keys cannot be stored.';
      case 'not_found':
        return 'That indexer no longer exists.';
      case 'invalid_request':
        return 'Check the inputs — the base URL must be a plain http(s) address, and names are 1-100 characters.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/** Maps the solver-settings API codes (M17 slice E, #245). */
export function solverSettingsErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'invalid_request':
        return 'Check the solver URL — it must be a plain http(s) address without credentials or query parameters.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/** User-facing text for a manual probe outcome (POST /indexers/:id/test). */
export function indexerTestResultText(result: IndexerTestResult): string {
  if (result.ok) {
    return result.name !== undefined ? `Connected — ${result.name}` : 'Connected';
  }
  return indexerProbeMessageText(result.message);
}

/** User-facing text for the persisted health outcome shown on each row. */
export function indexerHealthText(health: IndexerHealth): string {
  const when = new Date(health.checkedAt).toLocaleString();
  if (!health.ok) {
    return `Unhealthy — ${indexerProbeMessageText(health.message)} Checked ${when}.`;
  }
  return `Healthy · checked ${when}`;
}

/** Polls while an enabled indexer still waits for its first check. */
export function indexerRefetchInterval(
  indexers: Pick<IndexerDto, 'enabled' | 'health'>[] | undefined,
): number | false {
  return (indexers ?? []).some((indexer) => indexer.enabled && indexer.health === null)
    ? 3_000
    : false;
}

/**
 * Parses the categories field: a comma-separated list of positive integer
 * ids. Empty means "no restriction" — the search service then sends the full
 * category mapping for each media type.
 */
export type IndexerCategoriesParse = { ok: true; categories: number[] } | { ok: false };

export function parseIndexerCategories(input: string): IndexerCategoriesParse {
  const trimmed = input.trim();
  if (trimmed === '') {
    return { ok: true, categories: [] };
  }
  const categories: number[] = [];
  for (const part of trimmed.split(',')) {
    const value = part.trim();
    if (!/^\d+$/.test(value)) {
      return { ok: false };
    }
    const num = Number(value);
    if (!Number.isSafeInteger(num) || num <= 0) {
      return { ok: false };
    }
    if (!categories.includes(num)) {
      categories.push(num);
    }
  }
  return { ok: true, categories };
}

/** Short label for an indexer's category restriction on a list row. */
export function indexerCategoriesText(categories: number[]): string {
  return categories.length === 0 ? 'All categories' : `Categories: ${categories.join(', ')}`;
}

export const DOWNLOAD_CLIENT_TYPE_LABEL: Record<DownloadClientType, string> = {
  transmission: 'Transmission',
  qbittorrent: 'qBittorrent',
};

/**
 * Maps the download-client probe codes (#30/#31) to user-facing text. The
 * shared network codes delegate to the media-server probe mapper; rpc_error
 * means the client answered but rejected the request.
 */
export function downloadClientProbeMessageText(message: string | undefined): string {
  switch (message) {
    case 'rpc_error':
      return 'The client accepted the connection but rejected the request — check its configuration.';
    default:
      return probeMessageText(message);
  }
}

/** User-facing text for a manual probe outcome (POST /download-clients/:id/test). */
export function downloadClientTestResultText(result: DownloadClientTestResult): string {
  if (result.ok) {
    return result.version !== undefined ? `Connected — ${result.version}` : 'Connected';
  }
  return downloadClientProbeMessageText(result.message);
}

/** User-facing text for the persisted health outcome shown on each row. */
export function downloadClientHealthText(health: DownloadClientHealth): string {
  if (!health.ok) {
    return `Unhealthy — ${downloadClientProbeMessageText(health.message)}`;
  }
  const when = new Date(health.checkedAt).toLocaleString();
  return health.version !== undefined
    ? `Healthy — ${health.version} · checked ${when}`
    : `Healthy · checked ${when}`;
}

/** Maps the static download-client API codes to user-facing text (#33). */
export function downloadClientErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'credential_required':
        return 'A username and password are both required — or neither.';
      case 'credential_key_required':
        return 'Mediarr has no CREDENTIAL_KEY configured, so credentials cannot be stored.';
      case 'not_found':
        return 'That download client no longer exists.';
      case 'invalid_request':
        return 'Check the inputs — the URL must be a plain http(s) address, and names are 1-100 characters.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/**
 * Maps the acquisition-defaults API codes (#33). A not_found here means the
 * chosen default client no longer exists; invalid_request covers a category
 * that does not classify to its own module.
 */
export function downloadDefaultsErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'not_found':
        return 'That default download client no longer exists — pick another or clear it.';
      case 'invalid_request':
        return 'Check the defaults — a category must classify to its own module (the module ids and their app-name aliases: tv, sonarr, movies, radarr, music, lidarr, books, readarr).';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/** Maps the download-import settings API codes (#33). */
export function downloadImportSettingsErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'invalid_request':
        return 'Check the settings — the placement mode must be hardlink or move, and the file mode a 3-4 digit octal permission like 0644.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/** Maps the module visibility API codes (#166). */
export function moduleVisibilityErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'invalid_request':
        return 'Check the module list — ids are lowercase slugs and the hidden list is capped at 16.';
      case 'forbidden':
        return 'Only admins can manage module visibility.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/** Maps the static quality-profile API codes to user-facing text (issue #112). */
export function qualityProfileErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'duplicate_quality':
        return 'That quality is already in the list — each pair can appear only once.';
      case 'empty_qualities':
        return 'A profile needs at least one allowed quality.';
      case 'name_conflict':
        return 'Another profile already uses that name.';
      case 'default_protected':
        return 'The default profile cannot be deleted.';
      case 'not_found':
        return 'That profile no longer exists.';
      case 'invalid_request':
        return 'Check the inputs — names are 1-100 characters and the quality list is not empty.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/**
 * Shared issue-message renderer for both naming vocabularies (#112, #38):
 * the reason codes are the parser's, the length cap and the allowed
 * placeholder list belong to the module.
 */
function formatIssueMessage(
  reason: 'empty' | 'too_long' | 'unknown_placeholder',
  unknown: string[] | undefined,
  maxLength: number,
  placeholders: readonly string[],
): string {
  switch (reason) {
    case 'empty':
      return 'The format cannot be empty.';
    case 'too_long':
      return `The format must be at most ${maxLength} characters.`;
    case 'unknown_placeholder':
      return `Unknown placeholder${unknown !== undefined && unknown.length === 1 ? '' : 's'}: ${(unknown ?? []).join(', ')}. Allowed: ${placeholders.join(', ')}.`;
  }
}

/**
 * Client-side text for a format validation failure (issue #112) — the same
 * pure parser the server runs, so the editor explains problems before the
 * PUT ever fires.
 */
export function namingFormatIssueText(issue: EpisodeNamingFormatParse): string | null {
  return issue.ok
    ? null
    : formatIssueMessage(
        issue.reason,
        issue.unknown,
        EPISODE_NAMING_FORMAT_MAX_LENGTH,
        EPISODE_NAMING_PLACEHOLDERS,
      );
}

/**
 * Client-side text for a movie format validation failure (issue #38) — the
 * same shared parser over the movie vocabulary ({movie}, {year}).
 */
export function movieNamingFormatIssueText(issue: MovieNamingFormatParse): string | null {
  return issue.ok
    ? null
    : formatIssueMessage(
        issue.reason,
        issue.unknown,
        MOVIE_NAMING_FORMAT_MAX_LENGTH,
        MOVIE_NAMING_PLACEHOLDERS,
      );
}

/** Maps the episode-naming API codes; invalid_format carries the parse reason. */
export function episodeNamingErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const body = error.body as { error?: string; reason?: string; unknown?: string[] } | null;
    if (body?.error === 'invalid_format') {
      const reason = body.reason;
      if (reason === 'empty' || reason === 'too_long' || reason === 'unknown_placeholder') {
        return formatIssueMessage(
          reason,
          body.unknown,
          EPISODE_NAMING_FORMAT_MAX_LENGTH,
          EPISODE_NAMING_PLACEHOLDERS,
        );
      }
      return 'That format is not valid.';
    }
    switch (body?.error) {
      case 'episode_not_found':
        return 'That episode is no longer tracked.';
      case 'invalid_request':
        return 'Check the format.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/** Maps the movie-naming API codes (#38); invalid_format carries the parse reason. */
export function movieNamingErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const body = error.body as { error?: string; reason?: string; unknown?: string[] } | null;
    if (body?.error === 'invalid_format') {
      const reason = body.reason;
      if (reason === 'empty' || reason === 'too_long' || reason === 'unknown_placeholder') {
        return formatIssueMessage(
          reason,
          body.unknown,
          MOVIE_NAMING_FORMAT_MAX_LENGTH,
          MOVIE_NAMING_PLACEHOLDERS,
        );
      }
      return 'That format is not valid.';
    }
    switch (body?.error) {
      case 'movie_not_found':
        return 'That movie is no longer tracked.';
      case 'invalid_request':
        return 'Check the format.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/**
 * Client-side text for a music format validation failure (issue #42) — the
 * same shared parser over the music vocabulary ({artist}, {album}, {year},
 * {track:00}, {title}).
 */
export function musicNamingFormatIssueText(issue: MusicNamingFormatParse): string | null {
  return issue.ok
    ? null
    : formatIssueMessage(
        issue.reason,
        issue.unknown,
        MUSIC_NAMING_FORMAT_MAX_LENGTH,
        MUSIC_NAMING_PLACEHOLDERS,
      );
}

/** Maps the music-naming API codes (#42); invalid_format carries the parse reason. */
export function musicNamingErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const body = error.body as { error?: string; reason?: string; unknown?: string[] } | null;
    if (body?.error === 'invalid_format') {
      const reason = body.reason;
      if (reason === 'empty' || reason === 'too_long' || reason === 'unknown_placeholder') {
        return formatIssueMessage(
          reason,
          body.unknown,
          MUSIC_NAMING_FORMAT_MAX_LENGTH,
          MUSIC_NAMING_PLACEHOLDERS,
        );
      }
      return 'That format is not valid.';
    }
    switch (body?.error) {
      case 'track_not_found':
        return 'That track is no longer tracked.';
      case 'invalid_request':
        return 'Check the format.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/**
 * Maps the music quality-profile API codes (#41/#42) — the same static
 * codes the TV/movie profile mappers cover, with music wording: the
 * allow-list holds FORMATS, not resolution/source pairs.
 */
export function musicQualityProfileErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'duplicate_quality':
        return 'That format is already in the list — each format can appear only once.';
      case 'empty_qualities':
        return 'A profile needs at least one allowed format.';
      case 'name_conflict':
        return 'Another profile already uses that name.';
      case 'default_protected':
        return 'The default profile cannot be deleted.';
      case 'not_found':
        return 'That profile no longer exists.';
      case 'artist_not_found':
        return 'That artist is no longer tracked.';
      case 'unknown_profile':
        return 'That profile no longer exists.';
      case 'invalid_request':
        return 'Check the inputs — names are 1-100 characters and the format list is not empty.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/**
 * Client-side text for a books format validation failure (issue #46) — the
 * same shared parser over the books vocabulary ({author}, {title}, {year}).
 */
export function bookNamingFormatIssueText(issue: BookNamingFormatParse): string | null {
  return issue.ok
    ? null
    : formatIssueMessage(
        issue.reason,
        issue.unknown,
        BOOK_NAMING_FORMAT_MAX_LENGTH,
        BOOK_NAMING_PLACEHOLDERS,
      );
}

/** Maps the books-naming API codes (#46); invalid_format carries the parse reason. */
export function bookNamingErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const body = error.body as { error?: string; reason?: string; unknown?: string[] } | null;
    if (body?.error === 'invalid_format') {
      const reason = body.reason;
      if (reason === 'empty' || reason === 'too_long' || reason === 'unknown_placeholder') {
        return formatIssueMessage(
          reason,
          body.unknown,
          BOOK_NAMING_FORMAT_MAX_LENGTH,
          BOOK_NAMING_PLACEHOLDERS,
        );
      }
      return 'That format is not valid.';
    }
    switch (body?.error) {
      case 'edition_not_found':
        return 'That edition is no longer tracked.';
      case 'invalid_request':
        return 'Check the format.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/**
 * Maps the books quality-profile API codes (#45/#46) — the same static
 * codes the TV/movie/music profile mappers cover, with books wording: the
 * allow-list holds FORMATS, and profiles hang off authors.
 */
export function bookQualityProfileErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'duplicate_quality':
        return 'That format is already in the list — each format can appear only once.';
      case 'empty_qualities':
        return 'A profile needs at least one allowed format.';
      case 'name_conflict':
        return 'Another profile already uses that name.';
      case 'default_protected':
        return 'The default profile cannot be deleted.';
      case 'not_found':
        return 'That profile no longer exists.';
      case 'author_not_found':
        return 'That author is no longer tracked.';
      case 'unknown_profile':
        return 'That profile no longer exists.';
      case 'invalid_request':
        return 'Check the inputs — names are 1-100 characters and the format list is not empty.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/** Maps the filename-attribution API codes (issue #120). */
export function filenameAttributionErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.body as { error?: string } | null)?.error;
    switch (code) {
      case 'invalid_request':
        return 'The setting must be a boolean — try toggling again.';
      default:
        return `Request failed (HTTP ${error.status}).`;
    }
  }
  return 'Something went wrong.';
}

/** Catalog identity for a quality pair — the allow-list editor's dedupe key. */
export function qualityKey(quality: TvQuality): string {
  return `${quality.resolution}:${quality.source}`;
}

/** Appends a catalog quality to the ordered allow-list; duplicates are ignored. */
export function addQuality(list: TvQuality[], quality: TvQuality): TvQuality[] {
  return list.some((existing) => qualityKey(existing) === qualityKey(quality))
    ? list
    : [...list, quality];
}

/** Removes one quality from the allow-list by its catalog pair. */
export function removeQuality(list: TvQuality[], quality: TvQuality): TvQuality[] {
  return list.filter((existing) => qualityKey(existing) !== qualityKey(quality));
}

/** Reorders the allow-list one slot up/down; out-of-range moves are no-ops. */
export function moveQuality(list: TvQuality[], index: number, direction: -1 | 1): TvQuality[] {
  const target = index + direction;
  if (index < 0 || target < 0 || target >= list.length) {
    return list;
  }
  const next = [...list];
  const moved = next.splice(index, 1)[0];
  if (moved === undefined) {
    return list;
  }
  next.splice(target, 0, moved);
  return next;
}

/** Catalog identity for a music format — the allow-list editor's dedupe key. */
export function musicQualityKey(quality: MusicQuality): string {
  return quality.format;
}

/** Appends a catalog format to the ordered allow-list; duplicates are ignored. */
export function musicAddQuality(
  list: MusicQuality[],
  quality: MusicQuality,
): MusicQuality[] {
  return list.some((existing) => musicQualityKey(existing) === musicQualityKey(quality))
    ? list
    : [...list, quality];
}

/** Removes one format from the allow-list by its catalog format. */
export function musicRemoveQuality(list: MusicQuality[], quality: MusicQuality): MusicQuality[] {
  return list.filter((existing) => musicQualityKey(existing) !== musicQualityKey(quality));
}

/** Reorders the music allow-list one slot up/down; out-of-range moves are no-ops. */
export function musicMoveQuality(
  list: MusicQuality[],
  index: number,
  direction: -1 | 1,
): MusicQuality[] {
  const target = index + direction;
  if (index < 0 || target < 0 || target >= list.length) {
    return list;
  }
  const next = [...list];
  const moved = next.splice(index, 1)[0];
  if (moved === undefined) {
    return list;
  }
  next.splice(target, 0, moved);
  return next;
}

/** Catalog identity for a books format — the allow-list editor's dedupe key. */
export function bookQualityKey(quality: BookQuality): string {
  return quality.format;
}

/** Appends a catalog format to the ordered allow-list; duplicates are ignored. */
export function bookAddQuality(list: BookQuality[], quality: BookQuality): BookQuality[] {
  return list.some((existing) => bookQualityKey(existing) === bookQualityKey(quality))
    ? list
    : [...list, quality];
}

/** Removes one format from the allow-list by its catalog format. */
export function bookRemoveQuality(list: BookQuality[], quality: BookQuality): BookQuality[] {
  return list.filter((existing) => bookQualityKey(existing) !== bookQualityKey(quality));
}

/** Reorders the books allow-list one slot up/down; out-of-range moves are no-ops. */
export function bookMoveQuality(
  list: BookQuality[],
  index: number,
  direction: -1 | 1,
): BookQuality[] {
  const target = index + direction;
  if (index < 0 || target < 0 || target >= list.length) {
    return list;
  }
  const next = [...list];
  const moved = next.splice(index, 1)[0];
  if (moved === undefined) {
    return list;
  }
  next.splice(target, 0, moved);
  return next;
}

export const inputClass =
  'w-full rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-indigo-500';
export const labelClass = 'mb-1 block text-sm font-medium text-zinc-300';
export const secondaryButtonClass =
  'rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-50';
