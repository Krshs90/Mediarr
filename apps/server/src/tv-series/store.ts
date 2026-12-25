import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import {
  createTvRefreshStore,
  replaceSeriesTmdbId,
  type TvTmdbReplaceOutcome,
} from '@mediarr/module-tv';

/**
 * Persistence surface the series-admin service (issue #123) needs, so the
 * mutation logic is testable without a live Postgres — same pattern as
 * QualityProfileStore in quality-profiles/store.ts.
 */

export interface TvSeriesAdminRow {
  id: string;
  tmdbId: number | null;
  monitored: boolean;
}

export interface TvSeriesAdminStore {
  getSeries(id: string): Promise<TvSeriesAdminRow | null>;
  /** Writes the monitored flag; false when no such series exists. */
  setMonitored(id: string, monitored: boolean): Promise<boolean>;
  /**
   * Conflict-checked provider-id adoption — #107's store method reused
   * verbatim: returns false when another series already holds the id or
   * the row is no longer title-only.
   */
  adoptSeriesTmdbId(id: string, tmdbId: number): Promise<boolean>;
  /**
   * Explicit TMDB-id replacement (#131) in one transaction: the guarded
   * swap, the purge of file-less provider-created episodes, and the reset
   * of provider-managed series columns for re-backfill.
   */
  replaceTmdbId(
    id: string,
    oldTmdbId: number,
    newTmdbId: number,
  ): Promise<TvTmdbReplaceOutcome>;
}

export function createTvSeriesAdminStore(db: MediarrDb): TvSeriesAdminStore {
  // Reuse #107's conflict-checked adoption (unique-index check plus the
  // tmdb_id-IS-NULL-guarded write) instead of re-deriving it: the manual
  // identify flow and the auto-matching sweep must never diverge on what
  // "adopt" means.
  const refreshStore = createTvRefreshStore(db);
  return {
    async getSeries(id) {
      const [row] = await db
        .select({
          id: schema.tvSeries.id,
          tmdbId: schema.tvSeries.tmdbId,
          monitored: schema.tvSeries.monitored,
        })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.id, id))
        .limit(1);
      return row ?? null;
    },

    async setMonitored(id, monitored) {
      const [updated] = await db
        .update(schema.tvSeries)
        .set({ monitored })
        .where(eq(schema.tvSeries.id, id))
        .returning({ id: schema.tvSeries.id });
      return updated !== undefined;
    },

    adoptSeriesTmdbId(id, tmdbId) {
      return refreshStore.adoptSeriesTmdbId(id, tmdbId);
    },

    replaceTmdbId(id, oldTmdbId, newTmdbId) {
      return replaceSeriesTmdbId(db, id, oldTmdbId, newTmdbId);
    },
  };
}