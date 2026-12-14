import type { MovieFileQuality } from '@mediarr/shared';
import { parseMovieQuality } from '../import/filename.js';
import type { MovieRegradeStore } from './regrade-store.js';

/**
 * Re-grade sweep for existing movie rows (issue #37): re-parses the
 * quality tokens of every tracked movie that has a file and rewrites the
 * stored quality when it differs. Idempotent — safe to run after filename
 * fixes, profile edits (which may warrant a fresh look at the library) or
 * a manual trigger. Unparseable filenames are left exactly as they are:
 * quality stays null unless a previous parse graded it, and nothing is
 * ever guessed or cleared on a guess.
 */

export interface MovieRegradeSummary {
  /** Movie rows with a file path — the sweep's candidates. */
  moviesScanned: number;
  /** Rows whose stored quality changed (including null → graded). */
  moviesUpdated: number;
  /** Rows whose filename has no parseable quality — left untouched. */
  unparseable: number;
}

function sameQuality(a: MovieFileQuality | null, b: MovieFileQuality | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return a.resolution === b.resolution && a.source === b.source;
}

export async function runMovieRegrade(store: MovieRegradeStore): Promise<MovieRegradeSummary> {
  const rows = await store.listMoviesWithFile();

  let moviesUpdated = 0;
  let unparseable = 0;

  for (const row of rows) {
    const quality = parseMovieQuality(row.filePath);
    if (quality === null) {
      // Never guessed: an unparseable filename neither grades nor clears.
      unparseable += 1;
      continue;
    }
    if (sameQuality(quality, row.quality)) {
      continue;
    }
    await store.updateMovieQuality(row.id, quality);
    moviesUpdated += 1;
  }

  return {
    moviesScanned: rows.length,
    moviesUpdated,
    unparseable,
  };
}