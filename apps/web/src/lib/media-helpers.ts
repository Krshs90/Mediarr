import type { IndexerSearchError, TvQuality } from '@mediarr/shared';
import { ApiError } from './api';

/**
 * Media-neutral UI helpers shared across module pages (issue #38): the
 * quality badge, release-row formatting and the release-search error text
 * serve every media type, so they live here instead of in tv-helpers.ts —
 * which re-exports them so the TV imports stay stable. Module-specific
 * logic (calendar windows, series flows, movie flows) stays in the pages'
 * own helper modules.
 */

function apiErrorCode(error: ApiError): string {
  const body = error.body as { error?: unknown } | null;
  return body !== null && typeof body.error === 'string' ? body.error : '';
}

/**
 * Badge text for a graded quality (issue #112): "1080p · web". Accepts the
 * bare catalog pair too, so profile chips reuse it; ungraded rows (null)
 * render no badge rather than a placeholder. MovieFileQuality extends the
 * catalog pair, so graded movie qualities pass through as well.
 */
export function qualityBadgeText(quality: TvQuality | null): string | null {
  return quality === null ? null : `${quality.resolution} · ${quality.source}`;
}

/** The letter for the poster fallback tile (#124): first character, uppercased. */
export function posterInitial(title: string): string {
  const first = title.trim().charAt(0);
  return first === '' ? '?' : first.toUpperCase();
}

/** "Needs identify" pill text (#124): null once the row has a provider id. */
export function needsIdentifyLabel(tmdbId: number | null): string | null {
  return tmdbId === null ? 'Needs identify' : null;
}

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/**
 * Human-readable release size (issue #140): binary units, one decimal above
 * bytes. A feed without a size reports null and renders an em dash.
 */
export function formatReleaseSize(size: number | null): string {
  if (size === null) {
    return '—';
  }
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const label = SIZE_UNITS[unit] ?? 'TB';
  return unit === 0 ? `${size} ${label}` : `${value.toFixed(1)} ${label}`;
}

/** Seeder count for a release row; usenet feeds carry none and show an em dash. */
export function seedersLabel(seeders: number | null): string {
  if (seeders === null) {
    return '—';
  }
  return `${seeders} seeder${seeders === 1 ? '' : 's'}`;
}

/**
 * Error text for the release search panel (issue #140): the two codes a
 * user can act on (bad query, no indexers wired) get specific sentences.
 */
export function releaseSearchErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = apiErrorCode(error);
    if (code === 'invalid_query') {
      return 'Enter a search query — 1 to 200 characters.';
    }
    if (code === 'indexer_search_unavailable') {
      return 'Indexer search is not configured on this server — add indexers in Settings.';
    }
    return `Request failed (HTTP ${error.status}).`;
  }
  return 'Something went wrong.';
}

/**
 * Fan-out failure note (issue #140): when some indexers errored during a
 * search, say so without leaking ids or codes — the server logs carry them.
 */
export function releaseSearchFailureNote(errors: IndexerSearchError[]): string | null {
  if (errors.length === 0) {
    return null;
  }
  return `${errors.length} indexer${errors.length === 1 ? '' : 's'} failed — results may be incomplete.`;
}