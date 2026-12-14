import type { MovieMetadataSearchHit } from '@mediarr/shared';
import { ApiError } from '../lib/api';

/**
 * Pure management-flow logic for the Movies page (issue #38), kept out of
 * the components so the error and confirmation text are unit-testable —
 * the movie counterpart of tv-helpers.ts's series flows. Movies are flat:
 * identify has no replace flag and no purge summary (#131's machinery has
 * no movie equivalent), so what remains is the error text plus the
 * replacement confirmation sentence.
 */

function apiErrorCode(error: ApiError): string {
  const body = error.body as { error?: unknown } | null;
  return body !== null && typeof body.error === 'string' ? body.error : '';
}

/**
 * Error text for the movie management flows (issue #38): the identify
 * conflicts and the unconfigured provider are the states a user can act on,
 * so they get specific sentences; everything else falls back the way
 * seriesManagementErrorText does. There is no already_matched code — movies
 * re-identify directly — but a concurrent re-match surfaces as
 * match_changed from the guarded write.
 */
export function movieManagementErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = apiErrorCode(error);
    if (error.status === 409 && code === 'tmdb_id_conflict') {
      return 'Another movie already holds that TMDB id.';
    }
    if (error.status === 409 && code === 'match_changed') {
      return 'The movie’s match changed — refresh the page and try again.';
    }
    if (error.status === 503 && code === 'provider_not_configured') {
      return 'TMDB metadata is not configured on this server.';
    }
    if (error.status === 404) {
      return 'Movie not found.';
    }
    return `Request failed (HTTP ${error.status}).`;
  }
  return 'Something went wrong.';
}

/**
 * Confirmation sentence for replacing an existing match (issue #38): names
 * the incoming match and the id being replaced, mirroring the TV flow's
 * explicit opt-in (#132) — minus the purge counts, which movies don't have.
 */
export function movieIdentifyConfirmLabel(
  currentTmdbId: number,
  hit: Pick<MovieMetadataSearchHit, 'title' | 'releaseDate'>,
): string {
  const year = hit.releaseDate === null ? null : hit.releaseDate.slice(0, 4);
  const target = year === null ? `"${hit.title}"` : `"${hit.title}" (${year})`;
  return `Replace the match with ${target}? The movie is currently matched to TMDB ${currentTmdbId}.`;
}