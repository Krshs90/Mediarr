import { and, eq, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { TvEpisodeQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the TV import engine (issue #88) needs, so
 * attribution logic is testable without a live Postgres — same pattern as
 * LibraryStore in apps/server/src/libraries/store.ts.
 */

/** A synced episode item (media_items joined to a 'tv' media library). */
export interface TvImportItemRow {
  id: string;
  title: string;
  /** Walker details (issue #86 contract); `details` is jsonb, so unknown. */
  details: Record<string, unknown> | null;
}

/**
 * A synced series item (media_items joined to a 'tv' media library).
 * Jellyfin reports the SERIES-level TMDB id here — an episode item's own
 * ProviderIds.Tmdb is its episode id, which is not the series id (issue
 * #278). Plex libraries currently sync no series items at all.
 */
export interface TvSeriesItemRow {
  id: string;
  title: string;
  details: Record<string, unknown> | null;
}

/** A tv_series row as the issue #278 repair pass reads it. */
export interface TvSeriesIdRow {
  id: string;
  title: string;
  tmdbId: number | null;
}

export interface TvSeriesRow {
  id: string;
}

export interface TvEpisodeWrite {
  seasonId: string;
  /** Text episode number: single ("5") — multi-episode files write one row per number. */
  episodeNumber: string;
  title: string | null;
  mediaItemId: string;
  filePath: string;
  /** Graded filename quality (issue #110); null when no tokens parse. */
  quality: TvEpisodeQuality | null;
}

export interface TvImportStore {
  /** Every episode item under libraries mapped to the 'tv' module. */
  listEpisodeItems(): Promise<TvImportItemRow[]>;
  /**
   * Every series item under the same libraries (issue #278) — the only
   * place the series-level TMDB id is reported; the engine maps title →
   * id from these instead of reading episode items' own ids.
   */
  listSeriesItems(): Promise<TvSeriesItemRow[]>;
  /** Every tv_series row — the issue #278 repair pass scans these. */
  listSeriesRows(): Promise<TvSeriesIdRow[]>;
  findSeriesByTmdbId(tmdbId: number): Promise<TvSeriesRow | null>;
  findSeriesByTitle(title: string): Promise<TvSeriesRow | null>;
  createSeries(row: { title: string; tmdbId: number | null }): Promise<TvSeriesRow>;
  /**
   * Overwrites a series row's TMDB id (issue #278 repair). The engine
   * guards uniqueness first — a target id another row already holds is
   * never written — and the write skips rows that already carry the id;
   * resolves true when THIS call changed the row.
   */
  repairSeriesTmdbId(seriesId: string, tmdbId: number): Promise<boolean>;
  findSeason(seriesId: string, seasonNumber: number): Promise<TvSeriesRow | null>;
  createSeason(seriesId: string, seasonNumber: number): Promise<TvSeriesRow>;
  /** Insert-or-update by (seasonId, episodeNumber); re-imports refresh the file link. */
  upsertEpisode(row: TvEpisodeWrite): Promise<void>;
}

export function createTvImportStore(db: MediarrDb): TvImportStore {
  return {
    async listEpisodeItems() {
      const rows = await db
        .select({
          id: schema.mediaItems.id,
          title: schema.mediaItems.title,
          details: schema.mediaItems.details,
        })
        .from(schema.mediaItems)
        .innerJoin(
          schema.mediaLibraries,
          and(
            eq(schema.mediaItems.mediaLibraryId, schema.mediaLibraries.id),
            eq(schema.mediaLibraries.moduleId, 'tv'),
          ),
        )
        .where(eq(schema.mediaItems.contentType, 'episode'));
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        details: (row.details ?? null) as Record<string, unknown> | null,
      }));
    },

    async listSeriesItems() {
      const rows = await db
        .select({
          id: schema.mediaItems.id,
          title: schema.mediaItems.title,
          details: schema.mediaItems.details,
        })
        .from(schema.mediaItems)
        .innerJoin(
          schema.mediaLibraries,
          and(
            eq(schema.mediaItems.mediaLibraryId, schema.mediaLibraries.id),
            eq(schema.mediaLibraries.moduleId, 'tv'),
          ),
        )
        .where(eq(schema.mediaItems.contentType, 'series'));
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        details: (row.details ?? null) as Record<string, unknown> | null,
      }));
    },

    async listSeriesRows() {
      return db
        .select({
          id: schema.tvSeries.id,
          title: schema.tvSeries.title,
          tmdbId: schema.tvSeries.tmdbId,
        })
        .from(schema.tvSeries);
    },

    async findSeriesByTmdbId(tmdbId) {
      const [row] = await db
        .select({ id: schema.tvSeries.id })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.tmdbId, tmdbId))
        .limit(1);
      return row ?? null;
    },

    async findSeriesByTitle(title) {
      const [row] = await db
        .select({ id: schema.tvSeries.id })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.title, title))
        .limit(1);
      return row ?? null;
    },

    async createSeries(row) {
      const [created] = await db.insert(schema.tvSeries).values(row).returning({ id: schema.tvSeries.id });
      if (!created) {
        throw new Error('TV series insert returned no row');
      }
      return created;
    },

    async repairSeriesTmdbId(seriesId, tmdbId) {
      // IS DISTINCT FROM also covers the null case, so the write never
      // touches a row that already carries the target id.
      const updated = await db
        .update(schema.tvSeries)
        .set({ tmdbId })
        .where(
          and(
            eq(schema.tvSeries.id, seriesId),
            sql`${schema.tvSeries.tmdbId} IS DISTINCT FROM ${tmdbId}`,
          ),
        )
        .returning({ id: schema.tvSeries.id });
      return updated.length > 0;
    },

    async findSeason(seriesId, seasonNumber) {
      const [row] = await db
        .select({ id: schema.tvSeasons.id })
        .from(schema.tvSeasons)
        .where(
          and(
            eq(schema.tvSeasons.seriesId, seriesId),
            eq(schema.tvSeasons.seasonNumber, seasonNumber),
          ),
        )
        .limit(1);
      return row ?? null;
    },

    async createSeason(seriesId, seasonNumber) {
      const [created] = await db
        .insert(schema.tvSeasons)
        .values({ seriesId, seasonNumber })
        .returning({ id: schema.tvSeasons.id });
      if (!created) {
        throw new Error('TV season insert returned no row');
      }
      return created;
    },

    async upsertEpisode(row) {
      await db
        .insert(schema.tvEpisodes)
        .values({
          seasonId: row.seasonId,
          episodeNumber: row.episodeNumber,
          title: row.title,
          mediaItemId: row.mediaItemId,
          filePath: row.filePath,
          quality: row.quality,
        })
        .onConflictDoUpdate({
          target: [schema.tvEpisodes.seasonId, schema.tvEpisodes.episodeNumber],
          set: {
            title: row.title,
            mediaItemId: row.mediaItemId,
            filePath: row.filePath,
            quality: row.quality,
          },
        });
    },
  };
}