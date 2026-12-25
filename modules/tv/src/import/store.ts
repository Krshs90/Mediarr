import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { TvEpisodeQuality } from '@mediarr/shared';
import { replaceSeriesTmdbId } from '../series/replace-tmdb-id.js';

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
  /** Null when the item's title isn't this episode's own: a stored title is kept. */
  title: string | null;
  mediaItemId: string;
  filePath: string;
  /** Graded filename quality (issue #110); null when no tokens parse. */
  quality: TvEpisodeQuality | null;
}

/** An episode row currently linked to a synced item. */
export interface TvEpisodeLinkRow {
  id: string;
  seasonId: string;
  episodeNumber: string;
  mediaItemId: string;
}

export interface TvImportStore {
  /** Every episode item under libraries mapped to the 'tv' module. */
  listEpisodeItems(): Promise<TvImportItemRow[]>;
  /**
   * Every series item under the same libraries, in a stable order (issue
   * #278) — the only place the series-level TMDB id is reported; the
   * engine maps title → id from these, never from episode items' own ids.
   */
  listSeriesItems(): Promise<TvSeriesItemRow[]>;
  /** Every tv_series row — the issue #278 repair pass scans these. */
  listSeriesRows(): Promise<TvSeriesIdRow[]>;
  findSeriesByTmdbId(tmdbId: number): Promise<TvSeriesRow | null>;
  findSeriesByTitle(title: string): Promise<TvSeriesRow | null>;
  createSeries(row: { title: string; tmdbId: number | null }): Promise<TvSeriesRow>;
  /**
   * Swaps a series row's wrong TMDB id for the series-level one (issue #278
   * repair) and drops what the wrong match left behind: provider-managed
   * columns and file-less provider-created episodes. False when another row
   * holds the target id or the row no longer carries `wrongTmdbId`.
   */
  repairSeriesTmdbId(seriesId: string, wrongTmdbId: number, tmdbId: number): Promise<boolean>;
  findSeason(seriesId: string, seasonNumber: number): Promise<TvSeriesRow | null>;
  createSeason(seriesId: string, seasonNumber: number): Promise<TvSeriesRow>;
  /** Insert-or-update by (seasonId, episodeNumber); re-imports refresh the file link. */
  upsertEpisode(row: TvEpisodeWrite): Promise<void>;
  /** Every episode row linked to a synced item. */
  listEpisodeLinks(): Promise<TvEpisodeLinkRow[]>;
  /** Drops the file state of rows whose item no longer covers them; empty input is a no-op. */
  clearEpisodeFiles(episodeIds: string[]): Promise<void>;
}

/** Keeps single statements well under the Postgres parameter limit. */
const CLEAR_BATCH_SIZE = 500;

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
        .where(eq(schema.mediaItems.contentType, 'series'))
        // The engine takes the first item per title, so the order must not
        // change from run to run.
        .orderBy(asc(schema.mediaItems.id));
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

    async repairSeriesTmdbId(seriesId, wrongTmdbId, tmdbId) {
      const outcome = await replaceSeriesTmdbId(db, seriesId, wrongTmdbId, tmdbId);
      return outcome.status === 'replaced';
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
            ...(row.title === null ? {} : { title: row.title }),
            mediaItemId: row.mediaItemId,
            filePath: row.filePath,
            quality: row.quality,
          },
        });
    },

    async listEpisodeLinks() {
      const rows = await db
        .select({
          id: schema.tvEpisodes.id,
          seasonId: schema.tvEpisodes.seasonId,
          episodeNumber: schema.tvEpisodes.episodeNumber,
          mediaItemId: schema.tvEpisodes.mediaItemId,
        })
        .from(schema.tvEpisodes)
        .where(isNotNull(schema.tvEpisodes.mediaItemId));
      // isNotNull is a SQL filter, not a TS narrowing.
      return rows.filter((row): row is TvEpisodeLinkRow => row.mediaItemId !== null);
    },

    async clearEpisodeFiles(episodeIds) {
      for (let i = 0; i < episodeIds.length; i += CLEAR_BATCH_SIZE) {
        await db
          .update(schema.tvEpisodes)
          .set({ mediaItemId: null, filePath: null, quality: null })
          .where(inArray(schema.tvEpisodes.id, episodeIds.slice(i, i + CLEAR_BATCH_SIZE)));
      }
    },
  };
}
