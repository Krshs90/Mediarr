import type {
  TvCalendarEpisodeDto,
  TvGrabStatus,
  TvMetadataSearchHit,
  TvSeriesStatsDto,
} from '@mediarr/shared';
import { ApiError } from '../lib/api';

// Generic media helpers (#38) live in lib/media-helpers so the movie pages
// share them; re-exported here so the TV imports stay stable.
export {
  formatReleaseSize,
  needsIdentifyLabel,
  posterInitial as seriesInitial,
  qualityBadgeText,
  releaseSearchErrorText,
  releaseSearchFailureNote,
  seedersLabel,
} from '../lib/media-helpers';

/**
 * Pure calendar/missing-UI logic for the TV page (issue #104), kept out of
 * the component so the window math and grouping are unit-testable — same
 * posture as settings-helpers.ts.
 */

/** The calendar shows a month-ish window; slice F can grow this into a grid. */
export const CALENDAR_WINDOW_DAYS = 30;

export interface CalendarWindow {
  start: string;
  end: string;
}

/** Local-timezone YYYY-MM-DD; the API treats date-only bounds as UTC days. */
export function toDateOnly(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Shifts a YYYY-MM-DD date by `days`; the Date constructor normalizes overflow. */
export function shiftDateOnly(dateOnly: string, days: number): string {
  const [year = 1970, month = 1, day = 1] = dateOnly.split('-').map(Number);
  return toDateOnly(new Date(year, month - 1, day + days));
}

/**
 * The window is CALENDAR_WINDOW_DAYS days starting `daysFromToday` days from
 * today. Offset 0 means "now"; -30 means "the previous window".
 */
export function calendarWindow(daysFromToday: number, today: Date = new Date()): CalendarWindow {
  const start = shiftDateOnly(toDateOnly(today), daysFromToday);
  return { start, end: shiftDateOnly(start, CALENDAR_WINDOW_DAYS - 1) };
}

export interface EpisodeDayGroup {
  date: string;
  episodes: TvCalendarEpisodeDto[];
}

/** Groups episodes by their air date (UTC calendar day), dates ascending. */
export function groupEpisodesByDate(
  episodes: TvCalendarEpisodeDto[],
): EpisodeDayGroup[] {
  const byDate = new Map<string, TvCalendarEpisodeDto[]>();
  for (const episode of episodes) {
    const date = episode.airDate.slice(0, 10);
    const bucket = byDate.get(date);
    if (bucket) {
      bucket.push(episode);
    } else {
      byDate.set(date, [episode]);
    }
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, list]) => ({ date, episodes: list }));
}

/** "S01E05"; multi-episode ranges pad per number ("5-6" → "E05-06"). */
export function formatSeasonEpisode(seasonNumber: number, episodeNumber: string): string {
  const padded = episodeNumber
    .split('-')
    .map((part) => (/^\d+$/.test(part) ? part.padStart(2, '0') : part))
    .join('-');
  return `S${String(seasonNumber).padStart(2, '0')}E${padded}`;
}

/**
 * Grid meta line (issue #124): files on disk over tracked episodes, the
 * Sonarr-style "23/30". The ranking that produced bestQuality lives on the
 * server (pickBestQuality); the grid only renders it.
 */
export function seriesFileCountLabel(stats: TvSeriesStatsDto): string {
  return `${stats.withFile}/${stats.total}`;
}

function apiErrorCode(error: ApiError): string {
  const body = error.body as { error?: unknown } | null;
  return body !== null && typeof body.error === 'string' ? body.error : '';
}

/**
 * Error text for the series management flows (issue #125): the identify
 * conflicts and the unconfigured provider are the states a user can act on,
 * so they get specific sentences; everything else falls back the way
 * episodeNamingErrorText does.
 */
export function seriesManagementErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = apiErrorCode(error);
    if (error.status === 409 && code === 'already_matched') {
      return 'This series is already matched to a different TMDB id.';
    }
    if (error.status === 409 && code === 'tmdb_id_conflict') {
      return 'Another series already holds that TMDB id.';
    }
    if (error.status === 503 && code === 'provider_not_configured') {
      return 'TMDB metadata is not configured on this server.';
    }
    if (error.status === 404) {
      return 'Series not found.';
    }
    return `Request failed (HTTP ${error.status}).`;
  }
  return 'Something went wrong.';
}

/**
 * Replacement summary (issue #132): what a replace operation did to the
 * wrong match's provider-created episodes. Null when it changed nothing —
 * identify successes and clean replacements stay silent.
 */
export function seriesReplaceSummaryLabel(result: {
  purged: number;
  retained: number;
}): string | null {
  if (result.purged === 0 && result.retained === 0) {
    return null;
  }
  const plural = (count: number) => (count === 1 ? 'episode' : 'episodes');
  const parts: string[] = [];
  if (result.purged > 0) {
    parts.push(`Removed ${result.purged} wrong-match ${plural(result.purged)}`);
  }
  if (result.retained > 0) {
    parts.push(`kept ${result.retained} with files`);
  }
  const text = parts.join('; ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/**
 * Confirmation sentence for a replacement (issue #132): names the incoming
 * match and the id being replaced, so the explicit opt-in says exactly what
 * it will do before anything is deleted.
 */
export function seriesReplaceConfirmLabel(
  currentTmdbId: number,
  hit: Pick<TvMetadataSearchHit, 'title' | 'firstAiredAt'>,
): string {
  const year = hit.firstAiredAt === null ? null : hit.firstAiredAt.slice(0, 4);
  const target = year === null ? `"${hit.title}"` : `"${hit.title}" (${year})`;
  return `Replace the match with ${target}? The series is currently matched to TMDB ${currentTmdbId}.`;
}

/**
 * Error text for the grab button (issue #29): the codes a user can act on
 * get specific sentences — an ungrabbable link, a missing acquisition
 * default, a vanished scope, and the download-client's own refusals. The
 * codes are static server-side; none leaks upstream text.
 */
export function grabErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = apiErrorCode(error);
    if (code === 'not_grabbable') {
      return 'This release can’t be pushed to a download client — only magnet and .torrent links are grabbable.';
    }
    if (code === 'no_default_client') {
      return 'No default download client for TV — set one in Settings → Download clients.';
    }
    if (code === 'not_found') {
      return 'The series or download client no longer exists.';
    }
    if (error.status === 502) {
      return 'The download client didn’t accept the torrent — check its health in Settings.';
    }
    return `Request failed (HTTP ${error.status}).`;
  }
  return 'Something went wrong.';
}

/** Grab history status label (issue #29). */
export function grabStatusText(status: TvGrabStatus): string {
  switch (status) {
    case 'sent':
      return 'Sent';
    case 'imported':
      return 'Imported';
    case 'failed':
      return 'Failed';
  }
}

/** Grab history badge classes (issue #29): sent neutral, imported green, failed red. */
export function grabStatusBadgeClass(status: TvGrabStatus): string {
  switch (status) {
    case 'sent':
      return 'bg-zinc-800 text-zinc-300';
    case 'imported':
      return 'bg-emerald-500/15 text-emerald-400';
    case 'failed':
      return 'bg-red-500/15 text-red-400';
  }
}