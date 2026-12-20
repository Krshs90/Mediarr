import type { GrabStatus } from '@mediarr/shared';
import { ApiError } from './api';

/**
 * The grab UI helpers (#29 TV, #145 movies) — one implementation shared by
 * every module's detail page, moved out of tv-helpers.ts so the movie
 * detail page renders the same status vocabulary. #161/#176 reuse them.
 */

function apiErrorCode(error: ApiError): string {
  const body = error.body as { error?: unknown } | null;
  return body !== null && typeof body.error === 'string' ? body.error : '';
}

/**
 * The module nouns the grab error text needs (#29 shipped TV's, #145 adds
 * movies'): the display name for the acquisition-default sentence and the
 * scope noun for the vanished-entity sentence.
 */
export interface GrabErrorLabels {
  module: string;
  scope: string;
}

/**
 * Error text for the grab button (issue #29/#145): the codes a user can
 * act on get specific sentences — an ungrabbable link, a missing
 * acquisition default, a vanished scope, and the download-client's own
 * refusals. The codes are static server-side; none leaks upstream text.
 */
export function grabErrorText(error: unknown, labels: GrabErrorLabels): string {
  if (error instanceof ApiError) {
    const code = apiErrorCode(error);
    if (code === 'not_grabbable') {
      return 'This release can’t be pushed to a download client — only magnet and .torrent links are grabbable.';
    }
    if (code === 'no_default_client') {
      return `No default download client for ${labels.module} — set one in Settings → Download clients.`;
    }
    if (code === 'not_found') {
      return `The ${labels.scope} or download client no longer exists.`;
    }
    if (error.status === 502) {
      return 'The download client didn’t accept the torrent — check its health in Settings.';
    }
    return `Request failed (HTTP ${error.status}).`;
  }
  return 'Something went wrong.';
}

/** Grab history status label (issue #29/#145). */
export function grabStatusText(status: GrabStatus): string {
  switch (status) {
    case 'sent':
      return 'Sent';
    case 'imported':
      return 'Imported';
    case 'failed':
      return 'Failed';
  }
}

/** Grab history badge classes (issue #29/#145): sent neutral, imported green, failed red. */
export function grabStatusBadgeClass(status: GrabStatus): string {
  switch (status) {
    case 'sent':
      return 'bg-zinc-800 text-zinc-300';
    case 'imported':
      return 'bg-emerald-500/15 text-emerald-400';
    case 'failed':
      return 'bg-red-500/15 text-red-400';
  }
}