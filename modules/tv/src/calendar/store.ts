import { and, asc, eq, gte, isNull, lte, lt, ne } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { TV_EPISODE_QUALITY, type TvCalendarEpisodeDto, type TvEpisodeQuality } from '@mediarr/shared';

/**
 * Query surface the calendar / missing-episode routes (issue #102) need, so
 * route logic is testable without a live Postgres — same pattern as
 * TvImportStore in import/store.ts.
 */

/** One episode joined to its series/season context. */
export interface TvCalendarEpisodeRow {
  episodeId: string;
  seriesId: string;
  seriesTitle: string;
  seasonNumber: number;
  episodeNumber: string;
  title: string | null;
  airDate: Date;
  stillUrl: string | null;
  monitored: boolean;
  mediaItemId: string | null;
  filePath: string | null;
  /** Raw jsonb quality slot; parsed by toCalendarEpisodeDto (#112 badges). */
  quality: unknown;
}

export interface TvCalendarStore {
  /**
   * Episodes with an air date inside [start, end] (both bounds inclusive),
   * ordered by air date then series title. Episodes without an air date can
   * be neither upcoming nor missing, so they never appear.
   */
  listEpisodesInWindow(start: Date, end: Date): Promise<TvCalendarEpisodeRow[]>;
  /**
   * Sonarr's missing definition: monitored ∧ aired (airDate strictly before
   * `now`) ∧ no file linked (mediaItemId and filePath both null). Unaired or
   * unmonitored episodes are never "missing"; episode air date drives this,
   * not the series-level monitored flag. Specials (season 0) are left out
   * like the wanted sweep leaves them out (#297): rows tracked before that
   * rule are still monitored, and nothing in the UI can change it.
   */
  listMissingEpisodes(now: Date): Promise<TvCalendarEpisodeRow[]>;
}

/**
 * The jsonb quality slot holds a TV_EPISODE_QUALITY value when grading
 * (#110) wrote one; anything else — null, legacy rows, corruption — is
 * reported as ungraded rather than guessed at. Exported for reuse by the
 * series detail surface (issue #123) so both parse with one rule.
 */
export function parseEpisodeQuality(value: unknown): TvEpisodeQuality | null {
  const parsed = TV_EPISODE_QUALITY.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Serializes a store row into the shared calendar/missing DTO shape. */
export function toCalendarEpisodeDto(row: TvCalendarEpisodeRow): TvCalendarEpisodeDto {
  return {
    episodeId: row.episodeId,
    seriesId: row.seriesId,
    seriesTitle: row.seriesTitle,
    seasonNumber: row.seasonNumber,
    episodeNumber: row.episodeNumber,
    title: row.title,
    airDate: row.airDate.toISOString(),
    stillUrl: row.stillUrl,
    monitored: row.monitored,
    hasFile: row.mediaItemId !== null || row.filePath !== null,
    quality: parseEpisodeQuality(row.quality),
  };
}

export function createTvCalendarStore(db: MediarrDb): TvCalendarStore {
  // Built per query so constructing the store never touches ctx.db — the
  // module builds it eagerly at router creation.
  function base() {
    return db
      .select({
        episodeId: schema.tvEpisodes.id,
        seriesId: schema.tvSeries.id,
        seriesTitle: schema.tvSeries.title,
        seasonNumber: schema.tvSeasons.seasonNumber,
        episodeNumber: schema.tvEpisodes.episodeNumber,
        title: schema.tvEpisodes.title,
        airDate: schema.tvEpisodes.airDate,
        stillUrl: schema.tvEpisodes.stillUrl,
        monitored: schema.tvEpisodes.monitored,
        mediaItemId: schema.tvEpisodes.mediaItemId,
        filePath: schema.tvEpisodes.filePath,
        quality: schema.tvEpisodes.quality,
      })
      .from(schema.tvEpisodes)
      .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
      .innerJoin(schema.tvSeries, eq(schema.tvSeasons.seriesId, schema.tvSeries.id));
  }
  // The id settles ties (a season released on one day), so callers that page
  // through a list never see a row twice or miss one.
  const order = [
    asc(schema.tvEpisodes.airDate),
    asc(schema.tvSeries.title),
    asc(schema.tvEpisodes.id),
  ];

  return {
    async listEpisodesInWindow(start, end) {
      // gte/lte against a nullable column already excludes NULL air dates.
      const rows = await base()
        .where(and(gte(schema.tvEpisodes.airDate, start), lte(schema.tvEpisodes.airDate, end)))
        .orderBy(...order);
      return rows.map((row) => ({ ...row, airDate: row.airDate as Date }));
    },

    async listMissingEpisodes(now) {
      const rows = await base()
        .where(
          and(
            lt(schema.tvEpisodes.airDate, now),
            eq(schema.tvEpisodes.monitored, true),
            ne(schema.tvSeasons.seasonNumber, 0),
            isNull(schema.tvEpisodes.mediaItemId),
            isNull(schema.tvEpisodes.filePath),
          ),
        )
        .orderBy(...order);
      return rows.map((row) => ({ ...row, airDate: row.airDate as Date }));
    },
  };
}