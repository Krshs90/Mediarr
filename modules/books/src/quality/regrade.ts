import type { BookFileQuality } from '@mediarr/shared';
import { parseBookQuality } from '../import/filename.js';
import type { BookRegradeStore } from './regrade-store.js';

/**
 * Re-grade sweep for existing edition rows (issue #45): re-parses the
 * file extension of every tracked edition that has a file and rewrites
 * the stored quality when it differs. Idempotent — safe to run after
 * filename fixes, profile edits (which may warrant a fresh look at the
 * library) or a manual trigger. Unparseable filenames are left exactly
 * as they are: quality stays null unless a previous parse graded it, and
 * nothing is ever guessed or cleared on a guess.
 */

export interface BookRegradeSummary {
  /** Edition rows with a file path — the sweep's candidates. */
  editionsScanned: number;
  /** Rows whose stored quality changed (including null → graded). */
  editionsUpdated: number;
  /** Rows whose filename has no parseable quality — left untouched. */
  unparseable: number;
}

function sameQuality(a: BookFileQuality | null, b: BookFileQuality | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return a.format === b.format;
}

export async function runBookRegrade(store: BookRegradeStore): Promise<BookRegradeSummary> {
  const rows = await store.listBookEditionsWithFile();

  let editionsUpdated = 0;
  let unparseable = 0;

  for (const row of rows) {
    const quality = parseBookQuality(row.filePath);
    if (quality === null) {
      // Never guessed: an unparseable filename neither grades nor clears.
      unparseable += 1;
      continue;
    }
    if (sameQuality(quality, row.quality)) {
      continue;
    }
    await store.updateEditionQuality(row.id, quality);
    editionsUpdated += 1;
  }

  return {
    editionsScanned: rows.length,
    editionsUpdated,
    unparseable,
  };
}
