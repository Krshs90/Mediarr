import { and, asc, eq, inArray, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Persistence surface for the wanted-episode sweep (#29): which episodes
 * are missing (aired, monitored, no file) and when the sweep last looked
 * at each. Same test seam as every other store — the sweep runs against a
 * fake without a live Postgres.
 */
export interface TvWantedEpisodeRow {
  episodeId: string;
  /** Episode numbers are text: multi-episode rows carry ranges ("5-6"). */
  episodeNumber: string;
  seasonNumber: number;
  seriesId: string;
  seriesTitle: string;
  /** The series' assigned profile; null → the module's default. */
  qualityProfileId: string | null;
  lastWantedSearchAt: Date | null;
}

export interface TvWantedStore {
  /**
   * Missing episodes eligible for a search: aired, monitored (series AND
   * episode — an unmonitored series is never auto-searched, a stricter
   * scope than the calendar's /missing view), no file, and not searched
   * within the cooldown. Never-searched episodes sort first (coalesced to
   * -infinity), then least-recently-searched, then oldest aired — a
   * backlog of unmatchable releases can't starve the queue.
   * Single-episode rows only: a range ("5-6") can't be addressed by an
   * SxxExx query, so those stay manual grabs.
   * `excludeIds` are left out before the limit applies: dropped after it,
   * they would keep their place at the front and crowd out the rest (#294).
   */
  listWanted(
    now: Date,
    cooldownBefore: Date,
    limit: number,
    excludeIds: ReadonlySet<string>,
  ): Promise<TvWantedEpisodeRow[]>;
  /**
   * The season's file-less episodes among `episodeNumbers` — what a release
   * covering several episodes will fill, beyond the one it was searched for.
   */
  missingEpisodeIds(
    seriesId: string,
    seasonNumber: number,
    episodeNumbers: number[],
  ): Promise<string[]>;
  /** Stamps the search time so the cooldown applies; empty input is a no-op. */
  markSearched(episodeIds: string[], at: Date): Promise<void>;
}

export function createTvWantedStore(db: MediarrDb): TvWantedStore {
  const episodes = schema.tvEpisodes;
  const seasons = schema.tvSeasons;
  const series = schema.tvSeries;

  return {
    async listWanted(now, cooldownBefore, limit, excludeIds) {
      const rows = await db
        .select({
          episodeId: episodes.id,
          episodeNumber: episodes.episodeNumber,
          seasonNumber: seasons.seasonNumber,
          seriesId: series.id,
          seriesTitle: series.title,
          qualityProfileId: series.qualityProfileId,
          lastWantedSearchAt: episodes.lastWantedSearchAt,
        })
        .from(episodes)
        .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
        .innerJoin(series, eq(seasons.seriesId, series.id))
        .where(
          and(
            eq(series.monitored, true),
            eq(episodes.monitored, true),
            // Specials (season 0) are never auto-searched (#297).
            ne(seasons.seasonNumber, 0),
            // The missing-episode definition the calendar uses (#26): aired
            // and file-less. The comparison against a nullable air date
            // already excludes unaired rows.
            lt(episodes.airDate, now),
            isNull(episodes.filePath),
            isNull(episodes.mediaItemId),
            sql`${episodes.episodeNumber} ~ '^[0-9]+$'`,
            excludeIds.size > 0 ? notInArray(episodes.id, [...excludeIds]) : undefined,
            // Cooldown: recently searched episodes are skipped; NULL
            // (never searched) always qualifies.
            or(
              isNull(episodes.lastWantedSearchAt),
              lt(episodes.lastWantedSearchAt, cooldownBefore),
            ),
          ),
        )
        .orderBy(
          sql`coalesce(${episodes.lastWantedSearchAt}, '-infinity'::timestamptz) ASC`,
          asc(episodes.airDate),
        )
        .limit(limit);
      return rows;
    },

    async missingEpisodeIds(seriesId, seasonNumber, episodeNumbers) {
      if (episodeNumbers.length === 0) {
        return [];
      }
      const rows = await db
        .select({ episodeId: episodes.id })
        .from(episodes)
        .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
        .where(
          and(
            eq(seasons.seriesId, seriesId),
            eq(seasons.seasonNumber, seasonNumber),
            inArray(episodes.episodeNumber, episodeNumbers.map(String)),
            isNull(episodes.filePath),
            isNull(episodes.mediaItemId),
          ),
        );
      return rows.map((row) => row.episodeId);
    },

    async markSearched(episodeIds, at) {
      if (episodeIds.length === 0) {
        return;
      }
      await db
        .update(episodes)
        .set({ lastWantedSearchAt: at })
        .where(inArray(episodes.id, episodeIds));
    },
  };
}