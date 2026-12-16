import type { MusicFileQuality } from '@mediarr/shared';
import { parseMusicQuality } from '../import/filename.js';
import type { MusicRegradeStore } from './regrade-store.js';

/**
 * Re-grade sweep for existing track rows (issue #41): re-parses the file
 * extension (and any explicit bitrate token) of every tracked track that
 * has a file and rewrites the stored quality when it differs. Idempotent —
 * safe to run after filename fixes, profile edits (which may warrant a
 * fresh look at the library) or a manual trigger. Unparseable filenames
 * are left exactly as they are: quality stays null unless a previous parse
 * graded it, and nothing is ever guessed or cleared on a guess.
 */

export interface MusicRegradeSummary {
  /** Track rows with a file path — the sweep's candidates. */
  tracksScanned: number;
  /** Rows whose stored quality changed (including null → graded). */
  tracksUpdated: number;
  /** Rows whose filename has no parseable quality — left untouched. */
  unparseable: number;
}

function sameQuality(a: MusicFileQuality | null, b: MusicFileQuality | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return a.format === b.format && a.bitrateKbps === b.bitrateKbps;
}

export async function runMusicRegrade(store: MusicRegradeStore): Promise<MusicRegradeSummary> {
  const rows = await store.listMusicTracksWithFile();

  let tracksUpdated = 0;
  let unparseable = 0;

  for (const row of rows) {
    const quality = parseMusicQuality(row.filePath);
    if (quality === null) {
      // Never guessed: an unparseable filename neither grades nor clears.
      unparseable += 1;
      continue;
    }
    if (sameQuality(quality, row.quality)) {
      continue;
    }
    await store.updateTrackQuality(row.id, quality);
    tracksUpdated += 1;
  }

  return {
    tracksScanned: rows.length,
    tracksUpdated,
    unparseable,
  };
}