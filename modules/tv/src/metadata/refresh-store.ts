import { and, asc, eq, inArray, isNotNull, isNull, ne, notExists } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Persistence surface the metadata refresh engine (issue #103) needs, so the
 * attribution logic is testable without a live Postgres — same pattern as
 * TvImportStore in import/store.ts.
 */

export interface TvRefreshSeriesRow {
  id: string;
  tmdbId: number;
}

/** A monitored series without a provider id — the auto-match target (#107). */
export interface TvUnmatchedSeriesRow {
  id: string;
  title: string;
}

export interface TvRefreshEpisodeRow {
  id: string;
  episodeNumber: string;
}

export interface TvEpisodeMetadataWrite {
  seasonId: string;
  episodeNumber: string;
  title: string | null;
  /** YYYY-MM-DD from the provider, parsed to a UTC-midnight Date; null when unknown. */
  airDate: Date | null;
  stillUrl: string | null;
  /**
   * Provenance (issue #131): always true — the refresh engine only creates
   * provider rows, and a TMDB-id replacement purges marked rows that gained
   * no file. The import engine never writes the column, so file-linked
   * episodes stay out of the purge.
   */
  providerCreated: boolean;
  /** Defaults to true; specials (season 0) are inserted unmonitored (#297). */
  monitored?: boolean;
}

/**
 * Series-level provider values the metadata backfill (issue #123) can write.
 * Only keys present are applied — a field the provider doesn't report (or
 * reports null for) is never written, so tracked data is never erased.
 * The series title is deliberately absent: the import engine owns it.
 */
export interface TvSeriesMetadataValues {
  posterUrl?: string;
  overview?: string;
  status?: string;
  network?: string;
  /** Provider YYYY-MM-DD parsed to a UTC-midnight Date. */
  firstAiredAt?: Date;
}

export interface TvRefreshStore {
  /** Monitored series with a provider id — the only ones worth refreshing. */
  listMonitoredIdentifiedSeries(): Promise<TvRefreshSeriesRow[]>;
  /**
   * Monitored series without a provider id (issue #107). Unmonitored
   * title-only series never search — same quota discipline as the sweep.
   */
  listUnmatchedMonitoredSeries(): Promise<TvUnmatchedSeriesRow[]>;
  /**
   * Adopts a provider id for a title-only series (issue #107). Returns
   * false when another series already holds the id or the row is no
   * longer title-only — the unique index on tmdb_id makes adoption a
   * conflict-checked write, never a blind one.
   */
  adoptSeriesTmdbId(id: string, tmdbId: number): Promise<boolean>;
  findSeason(seriesId: string, seasonNumber: number): Promise<{ id: string } | null>;
  createSeason(seriesId: string, seasonNumber: number): Promise<{ id: string }>;
  listEpisodes(seasonId: string): Promise<TvRefreshEpisodeRow[]>;
  /**
   * Applies provider values to an existing row. Only keys present in
   * `values` are written — the engine passes just the non-null fields, so a
   * null from the provider never erases tracked data.
   */
  updateEpisodeMetadata(
    id: string,
    values: { title?: string; airDate?: Date; stillUrl?: string },
  ): Promise<void>;
  /** Creates a tracked episode the provider knows about but no file matches yet. */
  insertEpisode(row: TvEpisodeMetadataWrite): Promise<void>;
  /**
   * Removes file-less provider-created episodes belonging to a previous match
   * (#359) once every season of the current match has been fetched. Mirrors
   * replaceSeriesTmdbId (#131/#278): file-linked and non-provider rows are
   * never deleted.
   *
   * This runs on every refresh, not only after a re-match, so it is stricter
   * than the replacement: an episode a grab points to also survives, because
   * deleting it would take the grab's in-flight marker along. Nothing is
   * purged when the series no longer carries `tmdbId`, the id `keepBySeason`
   * was fetched for. Returns how many rows were deleted.
   */
  purgeStaleProviderEpisodes(
    seriesId: string,
    tmdbId: number,
    keepBySeason: ReadonlyMap<number, ReadonlySet<string>>,
  ): Promise<number>;
  /**
   * Backfills the series-level metadata columns (issue #123) for a matched
   * series. Write-through, never destructive: only keys present in `values`
   * are written — a null from the provider never erases tracked data.
   */
  updateSeriesMetadata(id: string, values: TvSeriesMetadataValues): Promise<void>;
}

export function createTvRefreshStore(db: MediarrDb): TvRefreshStore {
  return {
    async listMonitoredIdentifiedSeries() {
      const rows = await db
        .select({ id: schema.tvSeries.id, tmdbId: schema.tvSeries.tmdbId })
        .from(schema.tvSeries)
        .where(and(isNotNull(schema.tvSeries.tmdbId), eq(schema.tvSeries.monitored, true)))
        .orderBy(schema.tvSeries.title);
      // The query filters tmdbId to non-null; the cast keeps the row type
      // honest without a runtime re-check on every row.
      return rows.map((row) => ({ id: row.id, tmdbId: row.tmdbId as number }));
    },

    async listUnmatchedMonitoredSeries() {
      return db
        .select({ id: schema.tvSeries.id, title: schema.tvSeries.title })
        .from(schema.tvSeries)
        .where(and(isNull(schema.tvSeries.tmdbId), eq(schema.tvSeries.monitored, true)))
        .orderBy(schema.tvSeries.title);
    },

    async adoptSeriesTmdbId(id, tmdbId) {
      // Conflict check first: two title-only series with the same name can
      // match the same provider entry, and the unique index on tmdb_id
      // would turn the second adoption into a job-killing constraint error.
      const [conflict] = await db
        .select({ id: schema.tvSeries.id })
        .from(schema.tvSeries)
        .where(and(eq(schema.tvSeries.tmdbId, tmdbId), ne(schema.tvSeries.id, id)))
        .limit(1);
      if (conflict !== undefined) {
        return false;
      }
      // The isNull guard keeps a concurrent assignment from being overwritten;
      // the refresh job's fixed dedupe id already collapses concurrent runs.
      const [updated] = await db
        .update(schema.tvSeries)
        .set({ tmdbId })
        .where(and(eq(schema.tvSeries.id, id), isNull(schema.tvSeries.tmdbId)))
        .returning({ id: schema.tvSeries.id });
      return updated !== undefined;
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

    async listEpisodes(seasonId) {
      const rows = await db
        .select({ id: schema.tvEpisodes.id, episodeNumber: schema.tvEpisodes.episodeNumber })
        .from(schema.tvEpisodes)
        .where(eq(schema.tvEpisodes.seasonId, seasonId));
      return rows;
    },

    async updateEpisodeMetadata(id, values) {
      const set: { title?: string; airDate?: Date; stillUrl?: string } = {};
      if (values.title !== undefined) set.title = values.title;
      if (values.airDate !== undefined) set.airDate = values.airDate;
      if (values.stillUrl !== undefined) set.stillUrl = values.stillUrl;
      if (Object.keys(set).length === 0) return;
      await db.update(schema.tvEpisodes).set(set).where(eq(schema.tvEpisodes.id, id));
    },

    async insertEpisode(row) {
      await db.insert(schema.tvEpisodes).values({
        seasonId: row.seasonId,
        episodeNumber: row.episodeNumber,
        title: row.title,
        airDate: row.airDate,
        stillUrl: row.stillUrl,
        providerCreated: row.providerCreated,
        ...(row.monitored !== undefined ? { monitored: row.monitored } : {}),
      });
    },

    async purgeStaleProviderEpisodes(seriesId, tmdbId, keepBySeason) {
      const episodes = schema.tvEpisodes;
      const seasons = schema.tvSeasons;
      const grabEpisodes = schema.downloadGrabEpisodes;
      return db.transaction(async (tx) => {
        // The sweep read this id when it started. Locking the row makes a
        // concurrent re-match (replaceSeriesTmdbId) wait for this
        // transaction, so the check still holds when the delete runs.
        const [current] = await tx
          .select({ id: schema.tvSeries.id })
          .from(schema.tvSeries)
          .where(and(eq(schema.tvSeries.id, seriesId), eq(schema.tvSeries.tmdbId, tmdbId)))
          .for('no key update');
        if (current === undefined) {
          return 0;
        }

        const purgeable = and(
          eq(episodes.providerCreated, true),
          isNull(episodes.mediaItemId),
          isNull(episodes.filePath),
        );
        // Locked in id order, like the grab store's insert, so the two can
        // wait for each other but never deadlock.
        const candidates = await tx
          .select({
            id: episodes.id,
            seasonNumber: seasons.seasonNumber,
            episodeNumber: episodes.episodeNumber,
          })
          .from(episodes)
          .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
          .where(and(eq(seasons.seriesId, seriesId), purgeable))
          .orderBy(asc(episodes.id))
          .for('update', { of: episodes });
        const staleIds = candidates
          .filter((row) => keepBySeason.get(row.seasonNumber)?.has(row.episodeNumber) !== true)
          .map((row) => row.id);
        if (staleIds.length === 0) {
          return 0;
        }

        // The grab check belongs in this statement, not in the select above:
        // only a statement started after the locks were taken is sure to see
        // a grab that committed while the select waited for it.
        const purged = await tx
          .delete(episodes)
          .where(
            and(
              inArray(episodes.id, staleIds),
              purgeable,
              notExists(
                tx
                  .select({ id: grabEpisodes.id })
                  .from(grabEpisodes)
                  .where(eq(grabEpisodes.episodeId, episodes.id)),
              ),
            ),
          )
          .returning({ id: episodes.id });
        return purged.length;
      });
    },

    async updateSeriesMetadata(id, values) {
      const set: TvSeriesMetadataValues = {};
      if (values.posterUrl !== undefined) set.posterUrl = values.posterUrl;
      if (values.overview !== undefined) set.overview = values.overview;
      if (values.status !== undefined) set.status = values.status;
      if (values.network !== undefined) set.network = values.network;
      if (values.firstAiredAt !== undefined) set.firstAiredAt = values.firstAiredAt;
      if (Object.keys(set).length === 0) return;
      await db.update(schema.tvSeries).set(set).where(eq(schema.tvSeries.id, id));
    },
  };
}