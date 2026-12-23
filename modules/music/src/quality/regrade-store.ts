import { eq, isNotNull } from 'drizzle-orm';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';
import { MUSIC_FILE_QUALITY, type MusicFileQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the music re-grade engine (issue #41)
 * needs, so the sweep is testable without a live Postgres — same pattern
 * as the movies re-grade store (#37). `quality` is raw jsonb; rows are
 * only ever written by the import/re-grade engines, so a parse failure
 * here means data corruption, not user error.
 */

export interface MusicRegradeRow {
  id: string;
  filePath: string;
  /** Stored graded quality; null when the track was never graded. */
  quality: MusicFileQuality | null;
}

export interface MusicRegradeStore {
  /** Every track row that has a file path — the re-grade candidates. */
  listMusicTracksWithFile(): Promise<MusicRegradeRow[]>;
  updateTrackQuality(id: string, quality: MusicFileQuality): Promise<void>;
}

function parseStoredQuality(id: string, value: unknown): MusicFileQuality | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = MUSIC_FILE_QUALITY.safeParse(value);
  if (!parsed.success) {
    throw new StoredDataError(
      'invalid_stored_quality',
      `Music track ${id} has invalid stored quality`,
    );
  }
  return parsed.data;
}

export function createMusicRegradeStore(db: MediarrDb): MusicRegradeStore {
  return {
    async listMusicTracksWithFile() {
      const rows = await db
        .select({
          id: schema.musicTracks.id,
          filePath: schema.musicTracks.filePath,
          quality: schema.musicTracks.quality,
        })
        .from(schema.musicTracks)
        .where(isNotNull(schema.musicTracks.filePath));
      // isNotNull is a SQL filter, not a TS narrowing; the predicate keeps
      // the store's contract honest without a cast.
      return rows
        .filter(
          (row): row is { id: string; filePath: string; quality: unknown } =>
            row.filePath !== null,
        )
        .map((row) => ({
          id: row.id,
          filePath: row.filePath,
          quality: parseStoredQuality(row.id, row.quality),
        }));
    },

    async updateTrackQuality(id, quality) {
      await db
        .update(schema.musicTracks)
        .set({ quality })
        .where(eq(schema.musicTracks.id, id));
    },
  };
}