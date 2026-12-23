import { eq, isNotNull } from 'drizzle-orm';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';
import { TV_EPISODE_QUALITY, type TvEpisodeQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the re-grade engine (issue #110) needs, so
 * the sweep is testable without a live Postgres — same pattern as
 * TvImportStore in import/store.ts. `quality` is raw jsonb; rows are only
 * ever written by the import/re-grade engines, so a parse failure here
 * means data corruption, not user error (same stance as the quality-
 * profile service's toDto).
 */

export interface TvRegradeEpisodeRow {
  id: string;
  filePath: string;
  /** Stored graded quality; null when the episode was never graded. */
  quality: TvEpisodeQuality | null;
}

export interface TvRegradeStore {
  /** Every episode row that has a file path — the re-grade candidates. */
  listEpisodesWithFile(): Promise<TvRegradeEpisodeRow[]>;
  updateEpisodeQuality(id: string, quality: TvEpisodeQuality): Promise<void>;
}

function parseStoredQuality(id: string, value: unknown): TvEpisodeQuality | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = TV_EPISODE_QUALITY.safeParse(value);
  if (!parsed.success) {
    throw new StoredDataError(
      'invalid_stored_quality',
      `TV episode ${id} has invalid stored quality`,
    );
  }
  return parsed.data;
}

export function createTvRegradeStore(db: MediarrDb): TvRegradeStore {
  return {
    async listEpisodesWithFile() {
      const rows = await db
        .select({
          id: schema.tvEpisodes.id,
          filePath: schema.tvEpisodes.filePath,
          quality: schema.tvEpisodes.quality,
        })
        .from(schema.tvEpisodes)
        .where(isNotNull(schema.tvEpisodes.filePath));
      // isNotNull is a SQL filter, not a TS narrowing; the predicate keeps
      // the store's contract honest without a cast.
      return rows
        .filter((row): row is { id: string; filePath: string; quality: unknown } =>
          row.filePath !== null,
        )
        .map((row) => ({
          id: row.id,
          filePath: row.filePath,
          quality: parseStoredQuality(row.id, row.quality),
        }));
    },

    async updateEpisodeQuality(id, quality) {
      await db
        .update(schema.tvEpisodes)
        .set({ quality })
        .where(eq(schema.tvEpisodes.id, id));
    },
  };
}