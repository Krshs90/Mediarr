import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  BOOK_NAMING_DEFAULT_FORMAT,
  BOOK_NAMING_FORMAT_MAX_LENGTH,
  BOOK_NAMING_PLACEHOLDERS,
  EPISODE_NAMING_DEFAULT_FORMAT,
  EPISODE_NAMING_FORMAT_MAX_LENGTH,
  EPISODE_NAMING_PLACEHOLDERS,
  MOVIE_NAMING_DEFAULT_FORMAT,
  MOVIE_NAMING_FORMAT_MAX_LENGTH,
  MOVIE_NAMING_PLACEHOLDERS,
  MUSIC_NAMING_DEFAULT_FORMAT,
  MUSIC_NAMING_FORMAT_MAX_LENGTH,
  MUSIC_NAMING_PLACEHOLDERS,
  ROOT_FOLDER_MODULE,
  allBookQualities,
  allMusicQualities,
  allQualities,
  parseBookNamingFormat,
  parseEpisodeNamingFormat,
  parseMovieNamingFormat,
  parseMusicNamingFormat,
} from '@mediarr/shared';
import type {
  BookNamingFormatParse,
  BookNamingPreviewDto,
  BookQuality,
  BookQualityProfileDto,
  BookQualityProfileRequest,
  EpisodeNamingFormatParse,
  EpisodeNamingPreviewDto,
  IndexerDto,
  IndexerHealth,
  IndexerProtocol,
  IndexerRequest,
  IndexerTestResult,
  MediaLibraryDto,
  MediaServerDto,
  MediaServerHealth,
  MediaServerRequest,
  MediaServerTestResult,
  MediaServerType,
  MusicNamingFormatParse,
  MusicNamingPreviewDto,
  MusicQuality,
  MusicQualityProfileDto,
  MusicQualityProfileRequest,
  MovieNamingFormatParse,
  MovieNamingPreviewDto,
  MovieQualityProfileDto,
  QualityProfileRequest,
  RootFolderDto,
  RootFolderModule,
  RootFolderRequest,
  TvQuality,
  TvQualityProfileDto,
} from '@mediarr/shared';
import { bookFormatLabel } from './book-helpers';
import { musicFormatLabel } from './music-helpers';
import { qualityBadgeText } from './tv-helpers';

const TYPE_LABEL: Record<MediaServerType, string> = { plex: 'Plex', jellyfin: 'Jellyfin' };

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
    case 'not_found':
      return 'The library or its media server no longer exists.';
    case 'internal_error':
      return 'Internal error — check the server logs.';
    default:
      return probeMessageText(code ?? undefined);
  }
}

const MODULE_LABEL: Record<string, string> = {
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

const INDEXER_PROTOCOL_LABEL: Record<IndexerProtocol, string> = {
  torznab: 'Torznab',
  newznab: 'Newznab',
};

/**
 * Maps the indexer probe codes (issue #79) to user-facing text. The shared
 * network codes delegate to the media-server probe mapper.
 */
export function indexerProbeMessageText(message: string | undefined): string {
  switch (message) {
    case 'invalid_api_key':
      return 'Rejected: the API key is not valid.';
    case 'rate_limited':
      return 'The indexer is rate limiting requests — try again later.';
    case 'malformed_feed':
      return 'The indexer answered with something that is not a feed — the API path is likely wrong.';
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
      case 'api_key_required':
        return 'An API key is required — Torznab and Newznab indexers authenticate every request.';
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

/** User-facing text for a manual probe outcome (POST /indexers/:id/test). */
export function indexerTestResultText(result: IndexerTestResult): string {
  if (result.ok) {
    return result.name !== undefined ? `Connected — ${result.name}` : 'Connected';
  }
  return indexerProbeMessageText(result.message);
}

/** User-facing text for the persisted health outcome shown on each row. */
export function indexerHealthText(health: IndexerHealth): string {
  if (!health.ok) {
    return `Unhealthy — ${indexerProbeMessageText(health.message)}`;
  }
  const when = new Date(health.checkedAt).toLocaleString();
  return `Healthy · checked ${when}`;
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

const inputClass =
  'w-full rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-indigo-500';
const labelClass = 'mb-1 block text-sm font-medium text-zinc-300';
const secondaryButtonClass =
  'rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-50';

export default function Settings() {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-bold tracking-tight">Settings</h1>
        <p className="text-sm text-zinc-400">Server connections and application info</p>
      </header>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Account</h2>
        <ChangePasswordForm />
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Media servers</h2>
        {isAdmin ? (
          <MediaServersManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage media servers.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Libraries</h2>
        {isAdmin ? (
          <LibrariesManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can view libraries.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Root folders</h2>
        {isAdmin ? (
          <RootFoldersManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage root folders.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Indexers</h2>
        {isAdmin ? (
          <IndexersManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage indexers.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Quality profiles</h2>
        {isAdmin ? (
          <QualityProfilesManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage quality profiles.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Episode naming</h2>
        {isAdmin ? (
          <EpisodeNamingManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can configure episode naming.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Series attribution</h2>
        {isAdmin ? (
          <FilenameAttributionManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can configure series attribution.</p>
        )}
      </section>

      {/* Movie config (issue #38): the movie counterparts of the TV profile
          and naming sections above — parallel managers over the movie API
          surface (#37), sharing the pure quality/naming helpers. */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Movie quality profiles</h2>
        {isAdmin ? (
          <MovieQualityProfilesManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage movie quality profiles.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Movie naming</h2>
        {isAdmin ? (
          <MovieNamingManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can configure movie naming.</p>
        )}
      </section>

      {/* Music config (issue #42): the music counterparts of the movie
          profile and naming sections above — parallel managers over the
          music API surface (#41), sharing the pure naming helpers. */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Music quality profiles</h2>
        {isAdmin ? (
          <MusicQualityProfilesManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage music quality profiles.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Music naming</h2>
        {isAdmin ? (
          <MusicNamingManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can configure music naming.</p>
        )}
      </section>

      {/* Books config (issue #46): the books counterparts of the music
          profile and naming sections above — parallel managers over the
          books API surface (#45), sharing the pure naming helpers. */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Book quality profiles</h2>
        {isAdmin ? (
          <BookQualityProfilesManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage book quality profiles.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Book naming</h2>
        {isAdmin ? (
          <BookNamingManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can configure book naming.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Users</h2>
        {isAdmin ? (
          <UsersManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage users.</p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Download clients</h2>
        <p className="text-sm text-zinc-400">
          Transmission and qBittorrent integrations arrive with milestone M4.
        </p>
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">About</h2>
        <dl className="space-y-1 text-sm">
          <div className="flex gap-2">
            <dt className="text-zinc-500">Version:</dt>
            <dd className="text-zinc-200">{health.data?.version ?? '—'}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-zinc-500">API:</dt>
            <dd className="text-zinc-200">/api/v1</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}

function MediaServersManager() {
  const queryClient = useQueryClient();
  const servers = useQuery({ queryKey: ['media-servers'], queryFn: api.mediaServers });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<MediaServerDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const unhealthy = (servers.data ?? []).filter(
    (server) => server.health !== null && !server.health.ok,
  );

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteMediaServer(id),
  });
  const testMutation = useMutation({
    mutationFn: (id: string) => api.testMediaServer(id),
  });
  const syncLibrariesMutation = useMutation({
    mutationFn: (id: string) => api.triggerMediaServerSync(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <div className="space-y-4">
      {servers.isError && (
        <p className="text-sm text-red-400">{apiErrorText(servers.error)}</p>
      )}

      {servers.data?.length === 0 && !showForm && (
        <p className="text-sm text-zinc-400">
          No media servers connected yet. Add a Plex or Jellyfin server to start syncing
          libraries.
        </p>
      )}

      {unhealthy.length > 0 && (
        <div className="rounded-lg border border-red-900 bg-red-950/40 px-4 py-3 text-sm text-red-300">
          {unhealthy.length === 1
            ? `${unhealthy[0]?.name} is unhealthy.`
            : `${unhealthy.length} media servers are unhealthy.`}{' '}
          Results below are from the last health check — run Test to re-check now.
        </div>
      )}

      <ul className="space-y-2">
        {servers.data?.map((server) => {
          return (
            <li
              key={server.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-zinc-100">{server.name}</span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {TYPE_LABEL[server.type]}
                  </span>
                </div>
                <p className="truncate text-xs text-zinc-500">{server.url}</p>
                {server.health ? (
                  <p
                    className={`text-xs ${server.health.ok ? 'text-emerald-400' : 'text-red-400'}`}
                  >
                    {healthText(server.health)}
                  </p>
                ) : (
                  <p className="text-xs text-zinc-500">Not checked yet</p>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={syncLibrariesMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    syncLibrariesMutation.mutate(server.id, {
                      // Discovery runs as a background job; the Libraries
                      // section polls and picks the new rows up on its next
                      // refetch.
                      onSuccess: () =>
                        queryClient.invalidateQueries({ queryKey: ['libraries'] }),
                      onError: (error) => setActionError(apiErrorText(error)),
                    });
                  }}
                >
                  Sync libraries
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={testMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    testMutation.mutate(server.id, {
                      // The test result is persisted server-side; refetch so
                      // the health line is the single source of truth.
                      onSuccess: () =>
                        queryClient.invalidateQueries({ queryKey: ['media-servers'] }),
                      onError: (error) => setActionError(apiErrorText(error)),
                    });
                  }}
                >
                  Test
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  onClick={() => {
                    setActionError(null);
                    setShowForm(false);
                    setEditing(server);
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                  disabled={deleteMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    deleteMutation.mutate(server.id, {
                      onSuccess: () =>
                        queryClient.invalidateQueries({ queryKey: ['media-servers'] }),
                      onError: (error) => setActionError(apiErrorText(error)),
                    });
                  }}
                >
                  Delete
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm || editing ? (
        <ServerForm
          initial={editing}
          onSaved={closeForm}
          onCancel={closeForm}
        />
      ) : (
        <button
          type="button"
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          Add media server
        </button>
      )}
    </div>
  );
}

function LibrariesManager() {
  const queryClient = useQueryClient();
  // Sync jobs run asynchronously; polling keeps rows and statuses live —
  // faster while anything is mid-flight, slower when idle. Polling pauses
  // when the tab is hidden (react-query default).
  const libraries = useQuery({
    queryKey: ['libraries'],
    queryFn: api.libraries,
    refetchInterval: (query) =>
      (query.state.data ?? []).some((library) => library.syncState === 'syncing') ? 2_000 : 5_000,
  });
  // Shares the media-servers cache with MediaServersManager, so this is free
  // and only used to label which server a library lives on.
  const servers = useQuery({ queryKey: ['media-servers'], queryFn: api.mediaServers });
  const [actionError, setActionError] = useState<string | null>(null);

  const serverNameById = new Map((servers.data ?? []).map((server) => [server.id, server.name]));

  const syncMutation = useMutation({
    mutationFn: (id: string) => api.triggerLibrarySync(id),
  });

  function syncStatus(library: MediaLibraryDto): { text: string; className: string } {
    if (library.syncState === 'syncing') {
      return { text: 'Syncing…', className: 'animate-pulse text-indigo-400' };
    }
    if (library.syncState === 'error') {
      return { text: `Failed — ${syncErrorText(library.lastError)}`, className: 'text-red-400' };
    }
    if (library.lastSyncAt === null) {
      return { text: 'Never synced', className: 'text-zinc-500' };
    }
    return {
      text: `Synced · ${new Date(library.lastSyncAt).toLocaleString()}`,
      className: 'text-emerald-400',
    };
  }

  return (
    <div className="space-y-4">
      {libraries.isError && (
        <p className="text-sm text-red-400">{apiErrorText(libraries.error)}</p>
      )}

      {libraries.data?.length === 0 && (
        <p className="text-sm text-zinc-400">
          No libraries yet. Connect a media server above and press Sync libraries to discover
          them.
        </p>
      )}

      <ul className="space-y-2">
        {libraries.data?.map((library) => {
          const status = syncStatus(library);
          const serverName = serverNameById.get(library.mediaServerId);
          return (
            <li
              key={library.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-zinc-100">{library.name}</span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {library.contentType}
                  </span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {library.moduleId === null
                      ? 'No module'
                      : (MODULE_LABEL[library.moduleId] ?? library.moduleId)}
                  </span>
                </div>
                <p className="truncate text-xs text-zinc-500">
                  {library.itemCount} items
                  {serverName === undefined ? '' : ` · on ${serverName}`}
                </p>
                <p className={`text-xs ${status.className}`}>{status.text}</p>
              </div>
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={
                  library.syncState === 'syncing' ||
                  (syncMutation.isPending && syncMutation.variables === library.id)
                }
                onClick={() => {
                  setActionError(null);
                  syncMutation.mutate(library.id, {
                    // The trigger only queues the job; refetch so the row shows
                    // the syncing state and the poll picks up the outcome.
                    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['libraries'] }),
                    onError: (error) => setActionError(apiErrorText(error)),
                  });
                }}
              >
                Sync now
              </button>
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}
    </div>
  );
}

function IndexersManager() {
  const queryClient = useQueryClient();
  const indexers = useQuery({ queryKey: ['indexers'], queryFn: api.indexers });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<IndexerDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // The manual probe's outcome, shown on its row until the next action.
  const [probeOutcome, setProbeOutcome] = useState<{
    id: string;
    text: string;
    ok: boolean;
  } | null>(null);

  const unhealthy = (indexers.data ?? []).filter(
    (indexer) => indexer.enabled && indexer.health !== null && !indexer.health.ok,
  );

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteIndexer(id),
  });
  const testMutation = useMutation({
    mutationFn: (id: string) => api.testIndexer(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <div className="space-y-4">
      {indexers.isError && (
        <p className="text-sm text-red-400">{indexerErrorText(indexers.error)}</p>
      )}

      {indexers.data?.length === 0 && !showForm && (
        <p className="text-sm text-zinc-400">
          No indexers configured yet. Add a Torznab or Newznab indexer to enable release
          searches.
        </p>
      )}

      {unhealthy.length > 0 && (
        <div className="rounded-lg border border-red-900 bg-red-950/40 px-4 py-3 text-sm text-red-300">
          {unhealthy.length === 1
            ? `${unhealthy[0]?.name} is unhealthy.`
            : `${unhealthy.length} indexers are unhealthy.`}{' '}
          Results below are from the last health check — run Test to re-check now.
        </div>
      )}

      <ul className="space-y-2">
        {indexers.data?.map((indexer) => {
          return (
            <li
              key={indexer.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-zinc-100">{indexer.name}</span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {INDEXER_PROTOCOL_LABEL[indexer.protocol]}
                  </span>
                  {!indexer.enabled && (
                    <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                      disabled
                    </span>
                  )}
                </div>
                <p className="truncate text-xs text-zinc-500">
                  {indexer.baseUrl} · {indexerCategoriesText(indexer.categories)}
                </p>
                {!indexer.enabled ? (
                  <p className="text-xs text-zinc-500">
                    Disabled — skipped by searches and health checks
                  </p>
                ) : indexer.health ? (
                  <p
                    className={`text-xs ${indexer.health.ok ? 'text-emerald-400' : 'text-red-400'}`}
                  >
                    {indexerHealthText(indexer.health)}
                  </p>
                ) : (
                  <p className="text-xs text-zinc-500">Not checked yet</p>
                )}
                {probeOutcome !== null && probeOutcome.id === indexer.id && (
                  <p className={`text-xs ${probeOutcome.ok ? 'text-emerald-400' : 'text-red-400'}`}>
                    {probeOutcome.text}
                  </p>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={testMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    setProbeOutcome(null);
                    testMutation.mutate(indexer.id, {
                      // The probe result is persisted server-side; refetch so
                      // the health line is the single source of truth.
                      onSuccess: (result) => {
                        setProbeOutcome({
                          id: indexer.id,
                          text: indexerTestResultText(result),
                          ok: result.ok,
                        });
                        queryClient.invalidateQueries({ queryKey: ['indexers'] });
                      },
                      onError: (error) => setActionError(indexerErrorText(error)),
                    });
                  }}
                >
                  Test
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  onClick={() => {
                    setActionError(null);
                    setShowForm(false);
                    setEditing(indexer);
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                  disabled={deleteMutation.isPending}
                  onClick={() => {
                    setActionError(null);
                    deleteMutation.mutate(indexer.id, {
                      onSuccess: () =>
                        queryClient.invalidateQueries({ queryKey: ['indexers'] }),
                      onError: (error) => setActionError(indexerErrorText(error)),
                    });
                  }}
                >
                  Delete
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm || editing ? (
        <IndexerForm initial={editing} onSaved={closeForm} onCancel={closeForm} />
      ) : (
        <button
          type="button"
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          Add indexer
        </button>
      )}
    </div>
  );
}

function IndexerForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial: IndexerDto | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [protocol, setProtocol] = useState<IndexerProtocol>(initial?.protocol ?? 'torznab');
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [categoriesInput, setCategoriesInput] = useState(
    initial !== null ? initial.categories.join(', ') : '',
  );
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationFn: (body: IndexerRequest) =>
      initial ? api.updateIndexer(initial.id, body) : api.createIndexer(body),
  });

  // An omitted API key is rejected on create; on edit it keeps the stored one.
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const parsed = parseIndexerCategories(categoriesInput);
    if (!parsed.ok) {
      setError('Category ids must be positive integers, separated by commas.');
      return;
    }
    if (initial === null && apiKey === '') {
      setError('An API key is required.');
      return;
    }
    const request: IndexerRequest = { name, protocol, baseUrl, categories: parsed.categories, enabled };
    if (apiKey !== '') {
      request.apiKey = apiKey;
    }
    saveMutation.mutate(request, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['indexers'] });
        onSaved();
      },
      onError: (err) => setError(indexerErrorText(err)),
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? `Edit ${initial.name}` : 'Add indexer'}
      </h3>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="indexer-name" className={labelClass}>
            Name
          </label>
          <input
            id="indexer-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={100}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="indexer-protocol" className={labelClass}>
            Protocol
          </label>
          <select
            id="indexer-protocol"
            value={protocol}
            onChange={(event) => setProtocol(event.target.value as IndexerProtocol)}
            className={inputClass}
          >
            <option value="torznab">Torznab</option>
            <option value="newznab">Newznab</option>
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="indexer-url" className={labelClass}>
          Base URL
        </label>
        <input
          id="indexer-url"
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
          required
          type="url"
          placeholder="https://indexers.example.org/api"
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="indexer-api-key" className={labelClass}>
          API key {initial !== null ? '(leave blank to keep the stored one)' : ''}
        </label>
        <input
          id="indexer-api-key"
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          autoComplete="off"
          required={initial === null}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="indexer-categories" className={labelClass}>
          Categories
        </label>
        <input
          id="indexer-categories"
          value={categoriesInput}
          onChange={(event) => setCategoriesInput(event.target.value)}
          placeholder="e.g. 5000, 5030, 5040"
          className={inputClass}
        />
        <p className="mt-1 text-xs text-zinc-500">
          Torznab/Newznab category ids. Leave empty to search every category of each media
          type.
        </p>
      </div>

      <label className="flex items-center gap-2 text-sm text-zinc-300">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
          className="rounded border-zinc-700 bg-zinc-800"
        />
        Enabled — include this indexer in searches and health checks
      </label>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ChangePasswordForm() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const saveMutation = useMutation({
    mutationFn: api.changePassword,
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSaved(false);
    if (newPassword !== confirmPassword) {
      setError('The new passwords do not match.');
      return;
    }
    saveMutation.mutate(
      { currentPassword, newPassword },
      {
        onSuccess: () => {
          setSaved(true);
          setCurrentPassword('');
          setNewPassword('');
          setConfirmPassword('');
        },
        onError: (err) => setError(userErrorText(err)),
      },
    );
  }

  return (
    <form onSubmit={handleSubmit} className="max-w-md space-y-3">
      <p className="text-sm text-zinc-400">
        Rotating your password signs out every other device — you stay signed in here.
      </p>
      <div>
        <label htmlFor="current-password" className={labelClass}>
          Current password
        </label>
        <input
          id="current-password"
          type="password"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
          required
          autoComplete="current-password"
          className={inputClass}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="new-password" className={labelClass}>
            New password
          </label>
          <input
            id="new-password"
            type="password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            required
            minLength={8}
            autoComplete="new-password"
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="confirm-password" className={labelClass}>
            Confirm new password
          </label>
          <input
            id="confirm-password"
            type="password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            required
            minLength={8}
            autoComplete="new-password"
            className={inputClass}
          />
        </div>
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}
      {saved && (
        <p className="text-sm text-emerald-400">
          Password changed — other devices have been signed out.
        </p>
      )}
      <button
        type="submit"
        disabled={saveMutation.isPending}
        className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
      >
        Change password
      </button>
    </form>
  );
}

function UsersManager() {
  const queryClient = useQueryClient();
  const { user: actingUser } = useAuth();
  const users = useQuery({ queryKey: ['users'], queryFn: api.users });
  const [showForm, setShowForm] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const roleMutation = useMutation({
    mutationFn: ({ id, role }: { id: string; role: 'admin' | 'user' }) =>
      api.changeUserRole(id, { role }),
  });
  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteUser(id),
  });

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ['users'] });
    // A role change on the acting account is re-stamped server-side; refetch
    // the session so the UI can't show a stale role.
    queryClient.invalidateQueries({ queryKey: ['me'] });
  }

  return (
    <div className="space-y-4">
      {users.isError && <p className="text-sm text-red-400">{userErrorText(users.error)}</p>}

      <ul className="space-y-2">
        {users.data?.map((user) => {
          const isSelf = user.id === actingUser?.id;
          return (
            <li
              key={user.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-zinc-100">{user.username}</span>
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    {user.role}
                  </span>
                  {isSelf && (
                    <span className="rounded-full bg-indigo-950 px-2 py-0.5 text-xs text-indigo-300">
                      you
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-500">
                  Joined {new Date(user.createdAt).toLocaleDateString()}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label={`Role for ${user.username}`}
                  value={user.role}
                  disabled={roleMutation.isPending}
                  className={secondaryButtonClass}
                  onChange={(event) => {
                    setActionError(null);
                    roleMutation.mutate(
                      { id: user.id, role: event.target.value as 'admin' | 'user' },
                      {
                        onSuccess: refresh,
                        onError: (error) => setActionError(userErrorText(error)),
                      },
                    );
                  }}
                >
                  <option value="admin">admin</option>
                  <option value="user">user</option>
                </select>
                <button
                  type="button"
                  className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                  disabled={deleteMutation.isPending || isSelf}
                  title={isSelf ? 'You cannot delete your own account.' : undefined}
                  onClick={() => {
                    setActionError(null);
                    deleteMutation.mutate(user.id, {
                      onSuccess: refresh,
                      onError: (error) => setActionError(userErrorText(error)),
                    });
                  }}
                >
                  Delete
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm ? (
        <CreateUserForm
          onSaved={() => {
            refresh();
            setShowForm(false);
          }}
          onCancel={() => setShowForm(false)}
        />
      ) : (
        <button
          type="button"
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          Add user
        </button>
      )}
    </div>
  );
}

function CreateUserForm({
  onSaved,
  onCancel,
}: {
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'admin' | 'user'>('user');
  const [error, setError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationFn: api.createUser,
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate({ username, password, role }, {
      onSuccess: onSaved,
      onError: (err) => setError(userErrorText(err)),
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">Add user</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="new-username" className={labelClass}>
            Username
          </label>
          <input
            id="new-username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
            minLength={3}
            maxLength={64}
            autoComplete="off"
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="new-user-role" className={labelClass}>
            Role
          </label>
          <select
            id="new-user-role"
            value={role}
            onChange={(event) => setRole(event.target.value as 'admin' | 'user')}
            className={inputClass}
          >
            <option value="user">user</option>
            <option value="admin">admin</option>
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="new-user-password" className={labelClass}>
          Password
        </label>
        <input
          id="new-user-password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
          minLength={8}
          autoComplete="new-password"
          className={inputClass}
        />
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}
      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Create user
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function RootFoldersManager() {
  const queryClient = useQueryClient();
  const rootFolders = useQuery({ queryKey: ['root-folders'], queryFn: api.rootFolders });
  // Shares the libraries cache with LibrariesManager; only used to surface
  // modules that have synced libraries but no root folder yet.
  const libraries = useQuery({ queryKey: ['libraries'], queryFn: api.libraries });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<RootFolderDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteRootFolder(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  const libraryCountByModule = new Map<string, number>();
  for (const library of libraries.data ?? []) {
    if (library.moduleId !== null) {
      libraryCountByModule.set(
        library.moduleId,
        (libraryCountByModule.get(library.moduleId) ?? 0) + 1,
      );
    }
  }

  const folders = rootFolders.data ?? [];
  const unmappedModules = ROOT_FOLDER_MODULE.options.filter(
    (moduleId) =>
      (libraryCountByModule.get(moduleId) ?? 0) > 0 &&
      !folders.some((folder) => folder.moduleId === moduleId),
  );

  return (
    <div className="space-y-4">
      {rootFolders.isError && (
        <p className="text-sm text-red-400">{rootFolderErrorText(rootFolders.error)}</p>
      )}

      {unmappedModules.length > 0 && (
        <div className="rounded-lg border border-amber-900 bg-amber-950/40 px-4 py-3 text-sm text-amber-300">
          {unmappedModules.length === 1
            ? `${MODULE_LABEL[unmappedModules[0] ?? ''] ?? unmappedModules[0]} has synced libraries but no root folder.`
            : `${unmappedModules.length} modules have synced libraries but no root folder.`}{' '}
          Imported content would have nowhere to go until one is defined.
        </div>
      )}

      {folders.length === 0 && !showForm && !editing && (
        <p className="text-sm text-zinc-400">
          No root folders defined yet. A root folder says where a module&apos;s content
          lives — e.g. /media/tv for TV shows.
        </p>
      )}

      <ul className="space-y-2">
        {ROOT_FOLDER_MODULE.options.map((moduleId) => {
          const moduleFolders = folders.filter((folder) => folder.moduleId === moduleId);
          const libraryCount = libraryCountByModule.get(moduleId) ?? 0;
          if (moduleFolders.length === 0 && libraryCount === 0) {
            return null;
          }
          return (
            <li
              key={moduleId}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="font-medium text-zinc-100">
                  {
                    // eslint-disable-next-line security/detect-object-injection -- moduleId comes from the ROOT_FOLDER_MODULE enum, not user input
                    MODULE_LABEL[moduleId] ?? moduleId
                  }
                </span>
                <span className="text-xs text-zinc-500">
                  {libraryCount === 0
                    ? 'No libraries synced'
                    : `${libraryCount} synced ${libraryCount === 1 ? 'library' : 'libraries'}`}
                </span>
              </div>
              {moduleFolders.length === 0 ? (
                <p className="mt-1 text-xs text-amber-400">No root folder defined.</p>
              ) : (
                <ul className="mt-2 space-y-1">
                  {moduleFolders.map((folder) => (
                    <li
                      key={folder.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-zinc-800/60 px-3 py-2"
                    >
                      <code className="truncate text-xs text-zinc-200">{folder.path}</code>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className={secondaryButtonClass}
                          onClick={() => {
                            setActionError(null);
                            setShowForm(false);
                            setEditing(folder);
                          }}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                          disabled={deleteMutation.isPending}
                          onClick={() => {
                            setActionError(null);
                            deleteMutation.mutate(folder.id, {
                              onSuccess: () =>
                                queryClient.invalidateQueries({ queryKey: ['root-folders'] }),
                              onError: (error) => setActionError(rootFolderErrorText(error)),
                            });
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm || editing ? (
        <RootFolderForm initial={editing} onSaved={closeForm} onCancel={closeForm} />
      ) : (
        <button
          type="button"
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          Add root folder
        </button>
      )}
    </div>
  );
}

function RootFolderForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial: RootFolderDto | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [moduleId, setModuleId] = useState<RootFolderModule>(initial?.moduleId ?? 'tv');
  const [path, setPath] = useState(initial?.path ?? '');
  const [error, setError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationFn: (body: RootFolderRequest) =>
      initial ? api.updateRootFolder(initial.id, body) : api.createRootFolder(body),
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate({ moduleId, path }, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['root-folders'] });
        onSaved();
      },
      onError: (err) => setError(rootFolderErrorText(err)),
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? 'Edit root folder' : 'Add root folder'}
      </h3>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="root-folder-module" className={labelClass}>
            Module
          </label>
          <select
            id="root-folder-module"
            value={moduleId}
            onChange={(event) => setModuleId(event.target.value as RootFolderModule)}
            className={inputClass}
          >
            {ROOT_FOLDER_MODULE.options.map((option) => (
              <option key={option} value={option}>
                {
                  // eslint-disable-next-line security/detect-object-injection -- option comes from the ROOT_FOLDER_MODULE enum, not user input
                  MODULE_LABEL[option] ?? option
                }
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="root-folder-path" className={labelClass}>
            Path
          </label>
          <input
            id="root-folder-path"
            value={path}
            onChange={(event) => setPath(event.target.value)}
            required
            placeholder="/media/tv"
            className={inputClass}
          />
        </div>
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ServerForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial: MediaServerDto | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [type, setType] = useState<MediaServerType>(initial?.type ?? 'plex');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<MediaServerTestResult | null>(null);

  const saveMutation = useMutation({
    mutationFn: (body: MediaServerRequest) =>
      initial
        ? api.updateMediaServer(initial.id, body)
        : api.createMediaServer(body),
  });
  const testMutation = useMutation({
    mutationFn: (body: MediaServerRequest) => api.testMediaServerConfig(body),
  });

  // Empty credential fields are omitted: on create the server rejects with
  // credential_required; on edit the stored credential is kept.
  function buildRequest(): MediaServerRequest {
    const request: MediaServerRequest = { name, type, url };
    if (token) request.token = token;
    if (type === 'jellyfin') {
      if (username) request.username = username;
      if (password) request.password = password;
    }
    return request;
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate(buildRequest(), {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['media-servers'] });
        onSaved();
      },
      onError: (err) => setError(apiErrorText(err)),
    });
  }

  function handleTest() {
    setError(null);
    testMutation.mutate(buildRequest(), {
      onSuccess: (result) => setTestResult(result),
      onError: (err) => {
        setTestResult(null);
        setError(apiErrorText(err));
      },
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? `Edit ${initial.name}` : 'Add media server'}
      </h3>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="server-name" className={labelClass}>
            Name
          </label>
          <input
            id="server-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={100}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="server-type" className={labelClass}>
            Type
          </label>
          <select
            id="server-type"
            value={type}
            onChange={(event) => setType(event.target.value as MediaServerType)}
            className={inputClass}
          >
            <option value="plex">Plex</option>
            <option value="jellyfin">Jellyfin</option>
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="server-url" className={labelClass}>
          URL
        </label>
        <input
          id="server-url"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          required
          type="url"
          placeholder={type === 'plex' ? 'http://plex.local:32400' : 'http://jellyfin.local:8096'}
          className={inputClass}
        />
      </div>

      {type === 'plex' ? (
        <div>
          <label htmlFor="server-token" className={labelClass}>
            Plex token {initial ? '(leave blank to keep the stored one)' : ''}
          </label>
          <input
            id="server-token"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            autoComplete="off"
            className={inputClass}
          />
        </div>
      ) : (
        <div className="space-y-3">
          <div>
            <label htmlFor="server-token" className={labelClass}>
              Jellyfin API key {initial ? '(leave blank to keep the stored one)' : ''}
            </label>
            <input
              id="server-token"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoComplete="off"
              className={inputClass}
            />
          </div>
          <p className="text-xs text-zinc-500">
            Or sign in with a Jellyfin user — Mediarr exchanges the password for an API token
            and stores only the token, encrypted.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="server-username" className={labelClass}>
                Username
              </label>
              <input
                id="server-username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="off"
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="server-password" className={labelClass}>
                Password
              </label>
              <input
                id="server-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                type="password"
                autoComplete="off"
                className={inputClass}
              />
            </div>
          </div>
        </div>
      )}

      {testResult && (
        <p className={`text-sm ${testResult.ok ? 'text-emerald-400' : 'text-red-400'}`}>
          {testResultText(testResult)}
        </p>
      )}
      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={testMutation.isPending}
          onClick={handleTest}
        >
          Test connection
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function QualityProfilesManager() {
  const queryClient = useQueryClient();
  const profiles = useQuery({ queryKey: ['quality-profiles'], queryFn: api.qualityProfiles });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<TvQualityProfileDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteQualityProfile(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">
        A profile is an ordered allow-list of qualities. Import grading compares
        each episode against the profile assigned to its series.
      </p>
      {profiles.isError && (
        <p className="text-sm text-red-400">{qualityProfileErrorText(profiles.error)}</p>
      )}

      <ul className="space-y-2">
        {profiles.data?.map((profile) => (
          <li
            key={profile.id}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-zinc-100">{profile.name}</span>
                {profile.isDefault && (
                  <span className="rounded-full bg-indigo-950 px-2 py-0.5 text-xs text-indigo-300">
                    default
                  </span>
                )}
                {profile.upgradeAllowed && (
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    upgrades allowed
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={secondaryButtonClass}
                  onClick={() => {
                    setActionError(null);
                    setShowForm(false);
                    setEditing(profile);
                  }}
                >
                  Edit
                </button>
                {!profile.isDefault && (
                  <button
                    type="button"
                    className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                    disabled={deleteMutation.isPending}
                    onClick={() => {
                      setActionError(null);
                      deleteMutation.mutate(profile.id, {
                        onSuccess: () =>
                          queryClient.invalidateQueries({ queryKey: ['quality-profiles'] }),
                        onError: (error) => setActionError(qualityProfileErrorText(error)),
                      });
                    }}
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {profile.qualities.map((quality) => (
                <li
                  key={qualityKey(quality)}
                  className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300"
                >
                  {qualityBadgeText(quality)}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm || editing ? (
        <QualityProfileForm initial={editing} onSaved={closeForm} onCancel={closeForm} />
      ) : (
        <button
          type="button"
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          Add quality profile
        </button>
      )}
    </div>
  );
}

function QualityProfileForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial: TvQualityProfileDto | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [qualities, setQualities] = useState<TvQuality[]>(initial?.qualities ?? []);
  const [upgradeAllowed, setUpgradeAllowed] = useState(initial?.upgradeAllowed ?? true);
  const [error, setError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationFn: (body: QualityProfileRequest) =>
      initial ? api.updateQualityProfile(initial.id, body) : api.createQualityProfile(body),
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate(
      { name, qualities, upgradeAllowed },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ['quality-profiles'] });
          onSaved();
        },
        onError: (err) => setError(qualityProfileErrorText(err)),
      },
    );
  }

  const selected = new Set(qualities.map(qualityKey));
  const available = allQualities().filter((quality) => !selected.has(qualityKey(quality)));

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? `Edit ${initial.name}` : 'Add quality profile'}
      </h3>

      <div>
        <label htmlFor="profile-name" className={labelClass}>
          Name
        </label>
        <input
          id="profile-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={100}
          className={inputClass}
        />
      </div>

      <div>
        <span className={labelClass}>Allowed qualities — best first</span>
        {qualities.length === 0 ? (
          <p className="text-sm text-amber-400">
            Add at least one quality — grading needs a non-empty allow-list.
          </p>
        ) : (
          <ol className="space-y-1">
            {qualities.map((quality, index) => {
              const label = qualityBadgeText(quality) ?? '';
              return (
                <li
                  key={qualityKey(quality)}
                  className="flex items-center justify-between gap-2 rounded-md bg-zinc-800/60 px-3 py-1.5"
                >
                  <span className="text-sm text-zinc-200">{label}</span>
                  <span className="flex gap-1">
                    <button
                      type="button"
                      aria-label={`Move ${label} up`}
                      disabled={index === 0}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => moveQuality(list, index, -1))}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${label} down`}
                      disabled={index === qualities.length - 1}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => moveQuality(list, index, 1))}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${label}`}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => removeQuality(list, quality))}
                    >
                      ✕
                    </button>
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {available.map((quality) => (
            <button
              key={qualityKey(quality)}
              type="button"
              className="rounded-full border border-zinc-700 px-2 py-0.5 text-xs text-zinc-300 transition hover:bg-zinc-800"
              onClick={() => setQualities((list) => addQuality(list, quality))}
            >
              + {qualityBadgeText(quality)}
            </button>
          ))}
          {available.length === 0 && (
            <span className="text-xs text-zinc-500">Every catalog quality is allowed.</span>
          )}
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm text-zinc-300">
        <input
          type="checkbox"
          checked={upgradeAllowed}
          onChange={(event) => setUpgradeAllowed(event.target.checked)}
          className="size-4 accent-indigo-500"
        />
        Allow automatic upgrades within the list
      </label>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending || qualities.length === 0}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Naming-preview debounce (ms) — renders the in-progress format live (#112). */
const NAMING_PREVIEW_DEBOUNCE_MS = 300;

function EpisodeNamingManager() {
  const queryClient = useQueryClient();
  const naming = useQuery({ queryKey: ['episode-naming'], queryFn: api.episodeNaming });
  // The preview needs a tracked episode to render against; the missing list
  // is the smallest stable source and shares its cache with the TV page.
  const missing = useQuery({ queryKey: ['tv', 'missing'], queryFn: api.tvMissing });
  const [editedFormat, setEditedFormat] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState<EpisodeNamingPreviewDto | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const storedFormat = naming.data?.format ?? '';
  // null until the first edit: the editor shows the stored (or default)
  // format and diverges only when the user types.
  const effectiveFormat = editedFormat ?? storedFormat;
  const parsed = parseEpisodeNamingFormat(effectiveFormat);
  const previewFormat = parsed.ok ? parsed.format : null;
  const previewEpisodeId = missing.data?.episodes[0]?.episodeId ?? null;

  const saveMutation = useMutation({ mutationFn: api.setEpisodeNaming });

  // Live preview: a debounced server-side render of the in-progress format
  // through the format override, so the client never re-implements the
  // renderer. Invalid formats skip the call — the inline validation below
  // already explains why.
  useEffect(() => {
    if (previewEpisodeId === null || previewFormat === null) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      api.previewEpisodeNaming(previewEpisodeId, previewFormat).then(
        (result) => {
          if (active) {
            setPreview(result);
            setPreviewError(null);
          }
        },
        (err: unknown) => {
          if (active) {
            setPreview(null);
            setPreviewError(episodeNamingErrorText(err));
          }
        },
      );
    }, NAMING_PREVIEW_DEBOUNCE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [previewEpisodeId, previewFormat]);

  function updateFormat(next: string) {
    setEditedFormat(next);
    setSaved(false);
  }

  function handleSave() {
    if (!parsed.ok) {
      return;
    }
    setError(null);
    setSaved(false);
    saveMutation.mutate(parsed.format, {
      onSuccess: () => {
        setSaved(true);
        queryClient.invalidateQueries({ queryKey: ['episode-naming'] });
      },
      onError: (err) => setError(episodeNamingErrorText(err)),
    });
  }

  const dirty = parsed.ok && parsed.format !== storedFormat;

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">
        The filename template for tracked episodes. This configures and previews
        only — renaming files on disk executes in M10.
      </p>
      {naming.isError && (
        <p className="text-sm text-red-400">{episodeNamingErrorText(naming.error)}</p>
      )}

      <div>
        <label htmlFor="episode-naming-format" className={labelClass}>
          Format
        </label>
        <input
          id="episode-naming-format"
          value={effectiveFormat}
          onChange={(event) => updateFormat(event.target.value)}
          maxLength={EPISODE_NAMING_FORMAT_MAX_LENGTH}
          spellCheck={false}
          className={`${inputClass} font-mono`}
        />
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {EPISODE_NAMING_PLACEHOLDERS.map((token) => (
            <button
              key={token}
              type="button"
              className="rounded-full border border-zinc-700 px-2 py-0.5 font-mono text-xs text-zinc-300 transition hover:bg-zinc-800"
              onClick={() => updateFormat(`${effectiveFormat}${token}`)}
            >
              {token}
            </button>
          ))}
        </div>
        {editedFormat !== null && !parsed.ok && (
          <p className="mt-1.5 text-sm text-amber-400">
            {namingFormatIssueText(parsed) ?? 'That format is not valid.'}
          </p>
        )}
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
          Live preview
        </p>
        {previewEpisodeId === null ? (
          <p className="text-sm text-zinc-500">
            {missing.isLoading
              ? 'Loading a tracked episode…'
              : 'No tracked episodes yet — import a TV library to see a live preview.'}
          </p>
        ) : preview !== null ? (
          <div className="space-y-1">
            <p className="break-all font-mono text-sm text-zinc-200">
              {preview.path ?? preview.fileName}
            </p>
            {preview.path === null && (
              <p className="text-xs text-zinc-500">
                The series has no folder assigned — it previews as the bare filename.
              </p>
            )}
          </div>
        ) : previewError !== null ? (
          <p className="text-sm text-red-400">{previewError}</p>
        ) : (
          <p className="text-sm text-zinc-500">Rendering…</p>
        )}
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}
      {saved && <p className="text-sm text-emerald-400">Format saved.</p>}

      <div className="flex gap-2">
        <button
          type="button"
          disabled={!dirty || saveMutation.isPending}
          onClick={handleSave}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save format
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={() => updateFormat(EPISODE_NAMING_DEFAULT_FORMAT)}
        >
          Reset to default
        </button>
      </div>
    </div>
  );
}

/**
 * Filename→series attribution opt-in (issue #98, UI in #120): a single
 * boolean behind a switch. The server owns the semantics — the import
 * worker reads the setting per run, so saving here applies to the next
 * import with no restart.
 */
function FilenameAttributionManager() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['filename-attribution'],
    queryFn: api.filenameAttribution,
  });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const saveMutation = useMutation({
    mutationFn: (enabled: boolean) => api.setFilenameAttribution(enabled),
  });

  const enabled = query.data?.enabled ?? false;

  function handleToggle() {
    setError(null);
    setSaved(false);
    saveMutation.mutate(!enabled, {
      onSuccess: () => {
        setSaved(true);
        queryClient.invalidateQueries({ queryKey: ['filename-attribution'] });
      },
      onError: (err) => setError(filenameAttributionErrorText(err)),
    });
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">
        Some libraries store episode files without a parent series folder.
        When enabled, TV import recovers the series name from the filename —
        the part before the episode token — for those items only. Your media
        server&apos;s own series data always takes precedence, so a
        well-organized library is unaffected. Changes apply on the next
        import.
      </p>
      {query.isError && (
        <p className="text-sm text-red-400">{filenameAttributionErrorText(query.error)}</p>
      )}
      <div className="flex items-center gap-3">
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          disabled={query.isLoading || saveMutation.isPending}
          onClick={handleToggle}
          className={`relative h-6 w-11 rounded-full transition disabled:opacity-50 ${
            enabled ? 'bg-indigo-600' : 'bg-zinc-700'
          }`}
        >
          <span
            className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${
              enabled ? 'left-[22px]' : 'left-0.5'
            }`}
          />
        </button>
        <span className="text-sm font-medium text-zinc-200">
          {enabled ? 'Enabled — filenames are used as a fallback' : 'Disabled (default)'}
        </span>
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}
      {saved && <p className="text-sm text-emerald-400">Setting saved.</p>}
    </div>
  );
}

/**
 * Movie quality-profile management (issue #38): the movie counterpart of
 * QualityProfilesManager above — same allow-list editor over the movie API
 * surface (#37), which answers the same static error codes. The seeded
 * default ("Any") is protected from deletion; the detail page's picker
 * shares the ['movie-quality-profiles'] cache key.
 */
function MovieQualityProfilesManager() {
  const queryClient = useQueryClient();
  const profiles = useQuery({
    queryKey: ['movie-quality-profiles'],
    queryFn: api.movieQualityProfiles,
  });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<MovieQualityProfileDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteMovieQualityProfile(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">
        A profile is an ordered allow-list of qualities. Import grading
        compares each movie against the profile assigned to it.
      </p>
      {profiles.isError && (
        <p className="text-sm text-red-400">{qualityProfileErrorText(profiles.error)}</p>
      )}

      <ul className="space-y-2">
        {profiles.data?.map((profile) => (
          <li
            key={profile.id}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-zinc-100">{profile.name}</span>
                {profile.isDefault && (
                  <span className="rounded-full bg-indigo-950 px-2 py-0.5 text-xs text-indigo-300">
                    default
                  </span>
                )}
                {profile.upgradeAllowed && (
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    upgrades allowed
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={secondaryButtonClass}
                  onClick={() => {
                    setActionError(null);
                    setShowForm(false);
                    setEditing(profile);
                  }}
                >
                  Edit
                </button>
                {!profile.isDefault && (
                  <button
                    type="button"
                    className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                    disabled={deleteMutation.isPending}
                    onClick={() => {
                      setActionError(null);
                      deleteMutation.mutate(profile.id, {
                        onSuccess: () =>
                          queryClient.invalidateQueries({
                            queryKey: ['movie-quality-profiles'],
                          }),
                        onError: (error) => setActionError(qualityProfileErrorText(error)),
                      });
                    }}
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {profile.qualities.map((quality) => (
                <li
                  key={qualityKey(quality)}
                  className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300"
                >
                  {qualityBadgeText(quality)}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm || editing ? (
        <MovieQualityProfileForm
          initial={editing}
          onSaved={closeForm}
          onCancel={closeForm}
        />
      ) : (
        <button
          type="button"
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          Add movie quality profile
        </button>
      )}
    </div>
  );
}

function MovieQualityProfileForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial: MovieQualityProfileDto | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [qualities, setQualities] = useState<TvQuality[]>(initial?.qualities ?? []);
  const [upgradeAllowed, setUpgradeAllowed] = useState(initial?.upgradeAllowed ?? true);
  const [error, setError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationFn: (body: QualityProfileRequest) =>
      initial ? api.updateMovieQualityProfile(initial.id, body) : api.createMovieQualityProfile(body),
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate(
      { name, qualities, upgradeAllowed },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ['movie-quality-profiles'] });
          onSaved();
        },
        onError: (err) => setError(qualityProfileErrorText(err)),
      },
    );
  }

  const selected = new Set(qualities.map(qualityKey));
  const available = allQualities().filter((quality) => !selected.has(qualityKey(quality)));

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? `Edit ${initial.name}` : 'Add movie quality profile'}
      </h3>

      <div>
        <label htmlFor="movie-profile-name" className={labelClass}>
          Name
        </label>
        <input
          id="movie-profile-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={100}
          className={inputClass}
        />
      </div>

      <div>
        <span className={labelClass}>Allowed qualities — best first</span>
        {qualities.length === 0 ? (
          <p className="text-sm text-amber-400">
            Add at least one quality — grading needs a non-empty allow-list.
          </p>
        ) : (
          <ol className="space-y-1">
            {qualities.map((quality, index) => {
              const label = qualityBadgeText(quality) ?? '';
              return (
                <li
                  key={qualityKey(quality)}
                  className="flex items-center justify-between gap-2 rounded-md bg-zinc-800/60 px-3 py-1.5"
                >
                  <span className="text-sm text-zinc-200">{label}</span>
                  <span className="flex gap-1">
                    <button
                      type="button"
                      aria-label={`Move ${label} up`}
                      disabled={index === 0}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => moveQuality(list, index, -1))}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${label} down`}
                      disabled={index === qualities.length - 1}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => moveQuality(list, index, 1))}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${label}`}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => removeQuality(list, quality))}
                    >
                      ✕
                    </button>
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {available.map((quality) => (
            <button
              key={qualityKey(quality)}
              type="button"
              className="rounded-full border border-zinc-700 px-2 py-0.5 text-xs text-zinc-300 transition hover:bg-zinc-800"
              onClick={() => setQualities((list) => addQuality(list, quality))}
            >
              + {qualityBadgeText(quality)}
            </button>
          ))}
          {available.length === 0 && (
            <span className="text-xs text-zinc-500">Every catalog quality is allowed.</span>
          )}
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm text-zinc-300">
        <input
          type="checkbox"
          checked={upgradeAllowed}
          onChange={(event) => setUpgradeAllowed(event.target.checked)}
          className="size-4 accent-indigo-500"
        />
        Allow automatic upgrades within the list
      </label>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending || qualities.length === 0}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * Movie-naming config + live preview (issue #38): the movie counterpart of
 * EpisodeNamingManager above, over the {movie}/{year} vocabulary (#37). The
 * preview renders against the first tracked movie in the library — the
 * ['movies', 'library'] cache the Movies page shares — and the debounce,
 * format-override and dirty-state mechanics mirror #112 exactly.
 */
function MovieNamingManager() {
  const queryClient = useQueryClient();
  const naming = useQuery({ queryKey: ['movie-naming'], queryFn: api.movieNaming });
  // The preview needs a tracked movie to render against; the library grid
  // is the smallest stable source and shares its cache with the Movies page.
  const library = useQuery({ queryKey: ['movies', 'library'], queryFn: api.movieLibrary });
  const [editedFormat, setEditedFormat] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState<MovieNamingPreviewDto | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const storedFormat = naming.data?.format ?? '';
  // null until the first edit: the editor shows the stored (or default)
  // format and diverges only when the user types.
  const effectiveFormat = editedFormat ?? storedFormat;
  const parsed = parseMovieNamingFormat(effectiveFormat);
  const previewFormat = parsed.ok ? parsed.format : null;
  const previewMovieId = library.data?.movies[0]?.id ?? null;

  const saveMutation = useMutation({ mutationFn: api.setMovieNaming });

  // Live preview: a debounced server-side render of the in-progress format
  // through the format override, so the client never re-implements the
  // renderer. Invalid formats skip the call — the inline validation below
  // already explains why.
  useEffect(() => {
    if (previewMovieId === null || previewFormat === null) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      api.previewMovieNaming(previewMovieId, previewFormat).then(
        (result) => {
          if (active) {
            setPreview(result);
            setPreviewError(null);
          }
        },
        (err: unknown) => {
          if (active) {
            setPreview(null);
            setPreviewError(movieNamingErrorText(err));
          }
        },
      );
    }, NAMING_PREVIEW_DEBOUNCE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [previewMovieId, previewFormat]);

  function updateFormat(next: string) {
    setEditedFormat(next);
    setSaved(false);
  }

  function handleSave() {
    if (!parsed.ok) {
      return;
    }
    setError(null);
    setSaved(false);
    saveMutation.mutate(parsed.format, {
      onSuccess: () => {
        setSaved(true);
        queryClient.invalidateQueries({ queryKey: ['movie-naming'] });
      },
      onError: (err) => setError(movieNamingErrorText(err)),
    });
  }

  const dirty = parsed.ok && parsed.format !== storedFormat;

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">
        The filename template for tracked movies. This configures and previews
        only — renaming files on disk executes in M10.
      </p>
      {naming.isError && (
        <p className="text-sm text-red-400">{movieNamingErrorText(naming.error)}</p>
      )}

      <div>
        <label htmlFor="movie-naming-format" className={labelClass}>
          Format
        </label>
        <input
          id="movie-naming-format"
          value={effectiveFormat}
          onChange={(event) => updateFormat(event.target.value)}
          maxLength={MOVIE_NAMING_FORMAT_MAX_LENGTH}
          spellCheck={false}
          className={`${inputClass} font-mono`}
        />
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {MOVIE_NAMING_PLACEHOLDERS.map((token) => (
            <button
              key={token}
              type="button"
              className="rounded-full border border-zinc-700 px-2 py-0.5 font-mono text-xs text-zinc-300 transition hover:bg-zinc-800"
              onClick={() => updateFormat(`${effectiveFormat}${token}`)}
            >
              {token}
            </button>
          ))}
        </div>
        {editedFormat !== null && !parsed.ok && (
          <p className="mt-1.5 text-sm text-amber-400">
            {movieNamingFormatIssueText(parsed) ?? 'That format is not valid.'}
          </p>
        )}
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
          Live preview
        </p>
        {previewMovieId === null ? (
          <p className="text-sm text-zinc-500">
            {library.isLoading
              ? 'Loading a tracked movie…'
              : 'No tracked movies yet — import a movie library to see a live preview.'}
          </p>
        ) : preview !== null ? (
          <div className="space-y-1">
            <p className="break-all font-mono text-sm text-zinc-200">
              {preview.path ?? preview.fileName}
            </p>
            {preview.path === null && (
              <p className="text-xs text-zinc-500">
                The movie has no folder assigned — it previews as the bare filename.
              </p>
            )}
          </div>
        ) : previewError !== null ? (
          <p className="text-sm text-red-400">{previewError}</p>
        ) : (
          <p className="text-sm text-zinc-500">Rendering…</p>
        )}
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}
      {saved && <p className="text-sm text-emerald-400">Format saved.</p>}

      <div className="flex gap-2">
        <button
          type="button"
          disabled={!dirty || saveMutation.isPending}
          onClick={handleSave}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save format
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={() => updateFormat(MOVIE_NAMING_DEFAULT_FORMAT)}
        >
          Reset to default
        </button>
      </div>
    </div>
  );
}
/**
 * Music quality-profile management (issue #42): the music counterpart of
 * MovieQualityProfilesManager above — same allow-list editor over the
 * music API surface (#41), with the FORMAT vocabulary instead of
 * resolution/source pairs. The seeded default ("Any") is protected from
 * deletion; the artist detail's picker shares the ['music-quality-profiles']
 * cache key.
 */
function MusicQualityProfilesManager() {
  const queryClient = useQueryClient();
  const profiles = useQuery({
    queryKey: ['music-quality-profiles'],
    queryFn: api.musicQualityProfiles,
  });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<MusicQualityProfileDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteMusicQualityProfile(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">
        A profile is an ordered allow-list of formats. Import grading
        compares each track against the profile assigned to its artist.
      </p>
      {profiles.isError && (
        <p className="text-sm text-red-400">{musicQualityProfileErrorText(profiles.error)}</p>
      )}

      <ul className="space-y-2">
        {profiles.data?.map((profile) => (
          <li
            key={profile.id}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-zinc-100">{profile.name}</span>
                {profile.isDefault && (
                  <span className="rounded-full bg-indigo-950 px-2 py-0.5 text-xs text-indigo-300">
                    default
                  </span>
                )}
                {profile.upgradeAllowed && (
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    upgrades allowed
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={secondaryButtonClass}
                  onClick={() => {
                    setActionError(null);
                    setShowForm(false);
                    setEditing(profile);
                  }}
                >
                  Edit
                </button>
                {!profile.isDefault && (
                  <button
                    type="button"
                    className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                    disabled={deleteMutation.isPending}
                    onClick={() => {
                      setActionError(null);
                      deleteMutation.mutate(profile.id, {
                        onSuccess: () =>
                          queryClient.invalidateQueries({
                            queryKey: ['music-quality-profiles'],
                          }),
                        onError: (error) => setActionError(musicQualityProfileErrorText(error)),
                      });
                    }}
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {profile.qualities.map((quality) => (
                <li
                  key={musicQualityKey(quality)}
                  className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300"
                >
                  {musicFormatLabel(quality.format)}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm || editing ? (
        <MusicQualityProfileForm
          initial={editing}
          onSaved={closeForm}
          onCancel={closeForm}
        />
      ) : (
        <button
          type="button"
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          Add music quality profile
        </button>
      )}
    </div>
  );
}

function MusicQualityProfileForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial: MusicQualityProfileDto | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [qualities, setQualities] = useState<MusicQuality[]>(initial?.qualities ?? []);
  const [upgradeAllowed, setUpgradeAllowed] = useState(initial?.upgradeAllowed ?? true);
  const [error, setError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationFn: (body: MusicQualityProfileRequest) =>
      initial
        ? api.updateMusicQualityProfile(initial.id, body)
        : api.createMusicQualityProfile(body),
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate(
      { name, qualities, upgradeAllowed },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ['music-quality-profiles'] });
          onSaved();
        },
        onError: (err) => setError(musicQualityProfileErrorText(err)),
      },
    );
  }

  const selected = new Set(qualities.map(musicQualityKey));
  const available = allMusicQualities().filter(
    (quality) => !selected.has(musicQualityKey(quality)),
  );

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? `Edit ${initial.name}` : 'Add music quality profile'}
      </h3>

      <div>
        <label htmlFor="music-profile-name" className={labelClass}>
          Name
        </label>
        <input
          id="music-profile-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={100}
          className={inputClass}
        />
      </div>

      <div>
        <span className={labelClass}>Allowed formats — best first</span>
        {qualities.length === 0 ? (
          <p className="text-sm text-amber-400">
            Add at least one format — grading needs a non-empty allow-list.
          </p>
        ) : (
          <ol className="space-y-1">
            {qualities.map((quality, index) => {
              const label = musicFormatLabel(quality.format);
              return (
                <li
                  key={musicQualityKey(quality)}
                  className="flex items-center justify-between gap-2 rounded-md bg-zinc-800/60 px-3 py-1.5"
                >
                  <span className="text-sm text-zinc-200">{label}</span>
                  <span className="flex gap-1">
                    <button
                      type="button"
                      aria-label={`Move ${label} up`}
                      disabled={index === 0}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => musicMoveQuality(list, index, -1))}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${label} down`}
                      disabled={index === qualities.length - 1}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => musicMoveQuality(list, index, 1))}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${label}`}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => musicRemoveQuality(list, quality))}
                    >
                      ✕
                    </button>
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {available.map((quality) => (
            <button
              key={musicQualityKey(quality)}
              type="button"
              className="rounded-full border border-zinc-700 px-2 py-0.5 text-xs text-zinc-300 transition hover:bg-zinc-800"
              onClick={() => setQualities((list) => musicAddQuality(list, quality))}
            >
              + {musicFormatLabel(quality.format)}
            </button>
          ))}
          {available.length === 0 && (
            <span className="text-xs text-zinc-500">Every catalog format is allowed.</span>
          )}
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm text-zinc-300">
        <input
          type="checkbox"
          checked={upgradeAllowed}
          onChange={(event) => setUpgradeAllowed(event.target.checked)}
          className="size-4 accent-indigo-500"
        />
        Allow automatic upgrades within the list
      </label>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending || qualities.length === 0}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * Music-naming config + live preview (issue #42): the music counterpart of
 * MovieNamingManager above, over the {artist}/{album}/{year}/{track:00}/
 * {title} vocabulary (#41). The preview renders against the first tracked
 * track — reached through the artist/album detail chain, since the grid
 * only carries artists — and the debounce, format-override and
 * dirty-state mechanics mirror #112 exactly.
 */
function MusicNamingManager() {
  const queryClient = useQueryClient();
  const naming = useQuery({ queryKey: ['music-naming'], queryFn: api.musicNaming });
  // The preview needs a tracked track to render against; walk the first
  // artist → first album → first track chain through the detail reads.
  const library = useQuery({ queryKey: ['music', 'library'], queryFn: api.musicLibrary });
  const firstArtistId = library.data?.artists[0]?.id ?? null;
  const previewTrack = useQuery({
    queryKey: ['music', 'naming-preview-track', firstArtistId],
    queryFn: async () => {
      if (firstArtistId === null) {
        return null;
      }
      const artist = await api.musicArtistDetail(firstArtistId);
      const album = artist.albums[0];
      if (album === undefined) {
        return null;
      }
      const albumDetail = await api.musicAlbumDetail(album.id);
      return albumDetail.tracks[0] ?? null;
    },
    enabled: firstArtistId !== null,
  });
  const [editedFormat, setEditedFormat] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState<MusicNamingPreviewDto | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const storedFormat = naming.data?.format ?? '';
  // null until the first edit: the editor shows the stored (or default)
  // format and diverges only when the user types.
  const effectiveFormat = editedFormat ?? storedFormat;
  const parsed = parseMusicNamingFormat(effectiveFormat);
  const previewFormat = parsed.ok ? parsed.format : null;
  const previewTrackId = previewTrack.data?.id ?? null;

  const saveMutation = useMutation({ mutationFn: api.setMusicNaming });

  // Live preview: a debounced server-side render of the in-progress format
  // through the format override, so the client never re-implements the
  // renderer. Invalid formats skip the call — the inline validation below
  // already explains why.
  useEffect(() => {
    if (previewTrackId === null || previewFormat === null) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      api.previewMusicNaming(previewTrackId, previewFormat).then(
        (result) => {
          if (active) {
            setPreview(result);
            setPreviewError(null);
          }
        },
        (err: unknown) => {
          if (active) {
            setPreview(null);
            setPreviewError(musicNamingErrorText(err));
          }
        },
      );
    }, NAMING_PREVIEW_DEBOUNCE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [previewTrackId, previewFormat]);

  function updateFormat(next: string) {
    setEditedFormat(next);
    setSaved(false);
  }

  function handleSave() {
    if (!parsed.ok) {
      return;
    }
    setError(null);
    setSaved(false);
    saveMutation.mutate(parsed.format, {
      onSuccess: () => {
        setSaved(true);
        queryClient.invalidateQueries({ queryKey: ['music-naming'] });
      },
      onError: (err) => setError(musicNamingErrorText(err)),
    });
  }

  const dirty = parsed.ok && parsed.format !== storedFormat;

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">
        The filename template for tracked tracks. This configures and previews
        only — renaming files on disk executes in M10.
      </p>
      {naming.isError && (
        <p className="text-sm text-red-400">{musicNamingErrorText(naming.error)}</p>
      )}

      <div>
        <label htmlFor="music-naming-format" className={labelClass}>
          Format
        </label>
        <input
          id="music-naming-format"
          value={effectiveFormat}
          onChange={(event) => updateFormat(event.target.value)}
          maxLength={MUSIC_NAMING_FORMAT_MAX_LENGTH}
          spellCheck={false}
          className={`${inputClass} font-mono`}
        />
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {MUSIC_NAMING_PLACEHOLDERS.map((token) => (
            <button
              key={token}
              type="button"
              className="rounded-full border border-zinc-700 px-2 py-0.5 font-mono text-xs text-zinc-300 transition hover:bg-zinc-800"
              onClick={() => updateFormat(`${effectiveFormat}${token}`)}
            >
              {token}
            </button>
          ))}
        </div>
        {editedFormat !== null && !parsed.ok && (
          <p className="mt-1.5 text-sm text-amber-400">
            {musicNamingFormatIssueText(parsed) ?? 'That format is not valid.'}
          </p>
        )}
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
          Live preview
        </p>
        {previewTrackId === null ? (
          <p className="text-sm text-zinc-500">
            {library.isLoading || previewTrack.isPending
              ? 'Loading a tracked track…'
              : 'No tracked tracks yet — import the music library to see a live preview.'}
          </p>
        ) : preview !== null ? (
          <div className="space-y-1">
            <p className="break-all font-mono text-sm text-zinc-200">
              {preview.path ?? preview.fileName}
            </p>
            {preview.path === null && (
              <p className="text-xs text-zinc-500">
                The artist has no folder assigned — it previews as the bare filename.
              </p>
            )}
          </div>
        ) : previewError !== null ? (
          <p className="text-sm text-red-400">{previewError}</p>
        ) : (
          <p className="text-sm text-zinc-500">Rendering…</p>
        )}
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}
      {saved && <p className="text-sm text-emerald-400">Format saved.</p>}

      <div className="flex gap-2">
        <button
          type="button"
          disabled={!dirty || saveMutation.isPending}
          onClick={handleSave}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save format
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={() => updateFormat(MUSIC_NAMING_DEFAULT_FORMAT)}
        >
          Reset to default
        </button>
      </div>
    </div>
  );
}

/**
 * Books quality-profile management (issue #46): the books counterpart of
 * MusicQualityProfilesManager above — same allow-list editor over the
 * books API surface (#45), with the FORMAT vocabulary. The seeded default
 * ("Any") is protected from deletion; the author detail's picker shares
 * the ['book-quality-profiles'] cache key.
 */
function BookQualityProfilesManager() {
  const queryClient = useQueryClient();
  const profiles = useQuery({
    queryKey: ['book-quality-profiles'],
    queryFn: api.bookQualityProfiles,
  });
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<BookQualityProfileDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteBookQualityProfile(id),
  });

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">
        A profile is an ordered allow-list of formats. Import grading
        compares each edition against the profile assigned to its author.
      </p>
      {profiles.isError && (
        <p className="text-sm text-red-400">{bookQualityProfileErrorText(profiles.error)}</p>
      )}

      <ul className="space-y-2">
        {profiles.data?.map((profile) => (
          <li
            key={profile.id}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-zinc-100">{profile.name}</span>
                {profile.isDefault && (
                  <span className="rounded-full bg-indigo-950 px-2 py-0.5 text-xs text-indigo-300">
                    default
                  </span>
                )}
                {profile.upgradeAllowed && (
                  <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
                    upgrades allowed
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={secondaryButtonClass}
                  onClick={() => {
                    setActionError(null);
                    setShowForm(false);
                    setEditing(profile);
                  }}
                >
                  Edit
                </button>
                {!profile.isDefault && (
                  <button
                    type="button"
                    className="rounded-lg border border-red-900 px-3 py-1.5 text-sm text-red-400 transition hover:bg-red-950 disabled:opacity-50"
                    disabled={deleteMutation.isPending}
                    onClick={() => {
                      setActionError(null);
                      deleteMutation.mutate(profile.id, {
                        onSuccess: () =>
                          queryClient.invalidateQueries({
                            queryKey: ['book-quality-profiles'],
                          }),
                        onError: (error) => setActionError(bookQualityProfileErrorText(error)),
                      });
                    }}
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {profile.qualities.map((quality) => (
                <li
                  key={bookQualityKey(quality)}
                  className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300"
                >
                  {bookFormatLabel(quality.format)}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>

      {actionError && <p className="text-sm text-red-400">{actionError}</p>}

      {showForm || editing ? (
        <BookQualityProfileForm
          initial={editing}
          onSaved={closeForm}
          onCancel={closeForm}
        />
      ) : (
        <button
          type="button"
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500"
          onClick={() => {
            setActionError(null);
            setShowForm(true);
          }}
        >
          Add book quality profile
        </button>
      )}
    </div>
  );
}

function BookQualityProfileForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial: BookQualityProfileDto | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? '');
  const [qualities, setQualities] = useState<BookQuality[]>(initial?.qualities ?? []);
  const [upgradeAllowed, setUpgradeAllowed] = useState(initial?.upgradeAllowed ?? true);
  const [error, setError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationFn: (body: BookQualityProfileRequest) =>
      initial
        ? api.updateBookQualityProfile(initial.id, body)
        : api.createBookQualityProfile(body),
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    saveMutation.mutate(
      { name, qualities, upgradeAllowed },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ['book-quality-profiles'] });
          onSaved();
        },
        onError: (err) => setError(bookQualityProfileErrorText(err)),
      },
    );
  }

  const selected = new Set(qualities.map(bookQualityKey));
  const available = allBookQualities().filter(
    (quality) => !selected.has(bookQualityKey(quality)),
  );

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4 rounded-lg border border-zinc-800 bg-zinc-900 p-4"
    >
      <h3 className="text-sm font-semibold text-zinc-200">
        {initial ? `Edit ${initial.name}` : 'Add book quality profile'}
      </h3>

      <div>
        <label htmlFor="book-profile-name" className={labelClass}>
          Name
        </label>
        <input
          id="book-profile-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={100}
          className={inputClass}
        />
      </div>

      <div>
        <span className={labelClass}>Allowed formats — best first</span>
        {qualities.length === 0 ? (
          <p className="text-sm text-amber-400">
            Add at least one format — grading needs a non-empty allow-list.
          </p>
        ) : (
          <ol className="space-y-1">
            {qualities.map((quality, index) => {
              const label = bookFormatLabel(quality.format);
              return (
                <li
                  key={bookQualityKey(quality)}
                  className="flex items-center justify-between gap-2 rounded-md bg-zinc-800/60 px-3 py-1.5"
                >
                  <span className="text-sm text-zinc-200">{label}</span>
                  <span className="flex gap-1">
                    <button
                      type="button"
                      aria-label={`Move ${label} up`}
                      disabled={index === 0}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => bookMoveQuality(list, index, -1))}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${label} down`}
                      disabled={index === qualities.length - 1}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => bookMoveQuality(list, index, 1))}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${label}`}
                      className={secondaryButtonClass}
                      onClick={() => setQualities((list) => bookRemoveQuality(list, quality))}
                    >
                      ✕
                    </button>
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {available.map((quality) => (
            <button
              key={bookQualityKey(quality)}
              type="button"
              className="rounded-full border border-zinc-700 px-2 py-0.5 text-xs text-zinc-300 transition hover:bg-zinc-800"
              onClick={() => setQualities((list) => bookAddQuality(list, quality))}
            >
              + {bookFormatLabel(quality.format)}
            </button>
          ))}
          {available.length === 0 && (
            <span className="text-xs text-zinc-500">Every catalog format is allowed.</span>
          )}
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm text-zinc-300">
        <input
          type="checkbox"
          checked={upgradeAllowed}
          onChange={(event) => setUpgradeAllowed(event.target.checked)}
          className="size-4 accent-indigo-500"
        />
        Allow automatic upgrades within the list
      </label>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="flex gap-2 pt-1">
        <button
          type="submit"
          disabled={saveMutation.isPending || qualities.length === 0}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save
        </button>
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * Books-naming config + live preview (issue #46): the books counterpart of
 * MusicNamingManager above, over the {author}/{title}/{year} vocabulary
 * (#45). The preview renders against the first tracked edition — reached
 * through the author/book detail chain, since the grid only carries
 * authors — and the debounce, format-override and dirty-state mechanics
 * mirror #112 exactly.
 */
function BookNamingManager() {
  const queryClient = useQueryClient();
  const naming = useQuery({ queryKey: ['books-naming'], queryFn: api.bookNaming });
  // The preview needs a tracked edition to render against; walk the first
  // author → first book → first edition chain through the detail reads.
  const library = useQuery({ queryKey: ['books', 'library'], queryFn: api.booksLibrary });
  const firstAuthorId = library.data?.authors[0]?.id ?? null;
  const previewEdition = useQuery({
    queryKey: ['books', 'naming-preview-edition', firstAuthorId],
    queryFn: async () => {
      if (firstAuthorId === null) {
        return null;
      }
      const authorDetail = await api.bookAuthorDetail(firstAuthorId);
      const book = authorDetail.books[0];
      if (book === undefined) {
        return null;
      }
      const bookDetail = await api.bookDetail(book.id);
      return bookDetail.editions[0] ?? null;
    },
    enabled: firstAuthorId !== null,
  });
  const [editedFormat, setEditedFormat] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState<BookNamingPreviewDto | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const storedFormat = naming.data?.format ?? '';
  // null until the first edit: the editor shows the stored (or default)
  // format and diverges only when the user types.
  const effectiveFormat = editedFormat ?? storedFormat;
  const parsed = parseBookNamingFormat(effectiveFormat);
  const previewFormat = parsed.ok ? parsed.format : null;
  const previewEditionId = previewEdition.data?.id ?? null;

  const saveMutation = useMutation({ mutationFn: api.setBookNaming });

  // Live preview: a debounced server-side render of the in-progress format
  // through the format override, so the client never re-implements the
  // renderer. Invalid formats skip the call — the inline validation below
  // already explains why.
  useEffect(() => {
    if (previewEditionId === null || previewFormat === null) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      api.previewBookNaming(previewEditionId, previewFormat).then(
        (result) => {
          if (active) {
            setPreview(result);
            setPreviewError(null);
          }
        },
        (err: unknown) => {
          if (active) {
            setPreview(null);
            setPreviewError(bookNamingErrorText(err));
          }
        },
      );
    }, NAMING_PREVIEW_DEBOUNCE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [previewEditionId, previewFormat]);

  function updateFormat(next: string) {
    setEditedFormat(next);
    setSaved(false);
  }

  function handleSave() {
    if (!parsed.ok) {
      return;
    }
    setError(null);
    setSaved(false);
    saveMutation.mutate(parsed.format, {
      onSuccess: () => {
        setSaved(true);
        queryClient.invalidateQueries({ queryKey: ['books-naming'] });
      },
      onError: (err) => setError(bookNamingErrorText(err)),
    });
  }

  const dirty = parsed.ok && parsed.format !== storedFormat;

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-400">
        The filename template for tracked editions. This configures and
        previews only — renaming files on disk executes in M10.
      </p>
      {naming.isError && (
        <p className="text-sm text-red-400">{bookNamingErrorText(naming.error)}</p>
      )}

      <div>
        <label htmlFor="book-naming-format" className={labelClass}>
          Format
        </label>
        <input
          id="book-naming-format"
          value={effectiveFormat}
          onChange={(event) => updateFormat(event.target.value)}
          maxLength={BOOK_NAMING_FORMAT_MAX_LENGTH}
          spellCheck={false}
          className={`${inputClass} font-mono`}
        />
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {BOOK_NAMING_PLACEHOLDERS.map((token) => (
            <button
              key={token}
              type="button"
              className="rounded-full border border-zinc-700 px-2 py-0.5 font-mono text-xs text-zinc-300 transition hover:bg-zinc-800"
              onClick={() => updateFormat(`${effectiveFormat}${token}`)}
            >
              {token}
            </button>
          ))}
        </div>
        {editedFormat !== null && !parsed.ok && (
          <p className="mt-1.5 text-sm text-amber-400">
            {bookNamingFormatIssueText(parsed) ?? 'That format is not valid.'}
          </p>
        )}
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
          Live preview
        </p>
        {previewEditionId === null ? (
          <p className="text-sm text-zinc-500">
            {library.isLoading || previewEdition.isPending
              ? 'Loading a tracked edition…'
              : 'No tracked editions yet — import the book library to see a live preview.'}
          </p>
        ) : preview !== null ? (
          <div className="space-y-1">
            <p className="break-all font-mono text-sm text-zinc-200">
              {preview.path ?? preview.fileName}
            </p>
            {preview.path === null && (
              <p className="text-xs text-zinc-500">
                The author has no folder assigned — it previews as the bare filename.
              </p>
            )}
          </div>
        ) : previewError !== null ? (
          <p className="text-sm text-red-400">{previewError}</p>
        ) : (
          <p className="text-sm text-zinc-500">Rendering…</p>
        )}
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}
      {saved && <p className="text-sm text-emerald-400">Format saved.</p>}

      <div className="flex gap-2">
        <button
          type="button"
          disabled={!dirty || saveMutation.isPending}
          onClick={handleSave}
          className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
        >
          Save format
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={() => updateFormat(BOOK_NAMING_DEFAULT_FORMAT)}
        >
          Reset to default
        </button>
      </div>
    </div>
  );
}
