import { and, asc, eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type {
  TvEpisodeQuality,
  TvSeriesDetailDto,
  TvSeriesDetailEpisodeDto,
  TvSeriesDetailSeasonDto,
  TvSeriesListItemDto,
  TvSeriesStatsDto,
} from '@mediarr/shared';
import { parseEpisodeQuality } from '../calendar/store.js';
import { qualityRank } from '../quality/grade.js';

/**
 * Query surface the series-library grid/detail routes (issue #123) need, so
 * route logic is testable without a live Postgres — same pattern as
 * TvCalendarStore in calendar/store.ts.
 */

/**
 * One tracked series, joined with its quality-profile name (#109). Named
 * "library" to stay distinct from the import engine's TvSeriesRow.
 */
export interface TvSeriesLibraryRow {
  id: string;
  title: string;
  tmdbId: number | null;
  monitored: boolean;
  qualityProfileId: string | null;
  /** Null when the series falls back to the default profile. */
  qualityProfileName: string | null;
  overview: string | null;
  posterUrl: string | null;
  status: string | null;
  network: string | null;
  firstAiredAt: Date | null;
  path: string | null;
}

/** Per-episode facts the stats aggregation needs (one flat query). */
export interface TvSeriesEpisodeStatRow {
  seriesId: string;
  airDate: Date | null;
  mediaItemId: string | null;
  filePath: string | null;
  /** Raw jsonb quality slot; feeds pickBestQuality (#124). */
  quality: unknown;
}

/** A library row with its computed stats and representative quality. */
export interface TvSeriesLibraryEntry extends TvSeriesLibraryRow {
  stats: TvSeriesStatsDto;
  bestQuality: TvEpisodeQuality | null;
}

/** One episode in the detail tree, joined with its season number. */
export interface TvSeriesDetailEpisodeRow {
  episodeId: string;
  seasonNumber: number;
  episodeNumber: string;
  title: string | null;
  airDate: Date | null;
  stillUrl: string | null;
  mediaItemId: string | null;
  filePath: string | null;
  /** Raw jsonb quality slot; parsed by toDetailEpisodeDto (parse-never-guess). */
  quality: unknown;
}

export interface TvSeriesDetailRow {
  series: TvSeriesLibraryRow;
  /** Stats for this series alone. */
  stats: TvSeriesStatsDto;
  /** Representative quality (#124), same rule as the list surface. */
  bestQuality: TvEpisodeQuality | null;
  episodes: TvSeriesDetailEpisodeRow[];
}

export interface TvSeriesStore {
  /**
   * Every tracked series with its profile join, episode stats and
   * representative quality, ordered by title. `now` drives the "aired" stat
   * with the missing view's predicate (air date strictly in the past).
   */
  listSeries(now: Date): Promise<TvSeriesLibraryEntry[]>;
  /** The detail surface for one series; null when no such series exists. */
  getSeriesDetail(id: string, now: Date): Promise<TvSeriesDetailRow | null>;
}

function emptyStats(): TvSeriesStatsDto {
  return { total: 0, aired: 0, withFile: 0 };
}

/**
 * Aggregates episode stats per series from one flat query. The predicates
 * mirror the calendar/missing views exactly — aired = air date strictly
 * before `now`, withFile = linked to a media-server item or a file path —
 * and live in JS so the three counts share one definition and are unit
 * testable without a database.
 */
export function aggregateEpisodeStatsBySeries(
  rows: readonly TvSeriesEpisodeStatRow[],
  now: Date,
): Map<string, TvSeriesStatsDto> {
  const bySeries = new Map<string, TvSeriesStatsDto>();
  for (const row of rows) {
    let stats = bySeries.get(row.seriesId);
    if (stats === undefined) {
      stats = emptyStats();
      bySeries.set(row.seriesId, stats);
    }
    stats.total += 1;
    if (row.airDate !== null && row.airDate.getTime() < now.getTime()) {
      stats.aired += 1;
    }
    if (row.mediaItemId !== null || row.filePath !== null) {
      stats.withFile += 1;
    }
  }
  return bySeries;
}

/**
 * The representative-quality rule (issue #124): the best graded quality
 * among episodes that HAVE FILES. Ranking reuses qualityRank — the catalog
 * position #109/#110 made the source of truth for "better" — and the jsonb
 * slot is parsed never-guessed (#112's rule), so a malformed slot can
 * neither win the badge nor crash the grid.
 */
export function pickBestQuality(
  episodes: readonly { quality: unknown; hasFile: boolean }[],
): TvEpisodeQuality | null {
  let best: TvEpisodeQuality | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const episode of episodes) {
    if (!episode.hasFile) continue;
    const quality = parseEpisodeQuality(episode.quality);
    if (quality === null) continue;
    const rank = qualityRank(quality);
    // qualityRank is null only for pairs outside the catalog — parse
    // already enforces the enum, so this is defensive, never a guess.
    if (rank === null || rank >= bestRank) continue;
    bestRank = rank;
    best = quality;
  }
  return best;
}

function leadingEpisodeNumber(episodeNumber: string): number {
  const match = /^\d+/.exec(episodeNumber);
  return match === null ? Number.POSITIVE_INFINITY : Number(match[0]);
}

/**
 * Display order within a season: episode numbers are text (multi-episode
 * rows use ranges like "5-6"), so plain lexicographic order would sort
 * "10" before "2". Compare by the leading integer instead — ranges sort by
 * their start — with the raw text as tie-breaker; unparseable numbers sort
 * last.
 */
export function compareEpisodeNumbers(a: string, b: string): number {
  const numA = leadingEpisodeNumber(a);
  const numB = leadingEpisodeNumber(b);
  if (numA !== numB) {
    // Infinity never participates in arithmetic — it sorts last on its own.
    if (numA === Number.POSITIVE_INFINITY) return 1;
    if (numB === Number.POSITIVE_INFINITY) return -1;
    return numA - numB;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Serializes a detail episode row; the quality slot follows #112's rule. */
export function toDetailEpisodeDto(row: TvSeriesDetailEpisodeRow): TvSeriesDetailEpisodeDto {
  return {
    episodeId: row.episodeId,
    seasonNumber: row.seasonNumber,
    episodeNumber: row.episodeNumber,
    title: row.title,
    airDate: row.airDate?.toISOString() ?? null,
    stillUrl: row.stillUrl,
    hasFile: row.mediaItemId !== null || row.filePath !== null,
    quality: parseEpisodeQuality(row.quality),
  };
}

/** Groups detail episodes into seasons, each in display order. */
export function groupSeasons(
  episodes: readonly TvSeriesDetailEpisodeRow[],
): TvSeriesDetailSeasonDto[] {
  const bySeason = new Map<number, TvSeriesDetailEpisodeRow[]>();
  for (const episode of episodes) {
    const list = bySeason.get(episode.seasonNumber);
    if (list === undefined) {
      bySeason.set(episode.seasonNumber, [episode]);
    } else {
      list.push(episode);
    }
  }
  return [...bySeason.entries()]
    .sort(([a], [b]) => a - b)
    .map(([seasonNumber, list]) => ({
      seasonNumber,
      episodes: [...list]
        .sort((x, y) => compareEpisodeNumbers(x.episodeNumber, y.episodeNumber))
        .map(toDetailEpisodeDto),
    }));
}

/** Serializes a library entry into the shared grid/list DTO shape. */
export function toSeriesListItemDto(entry: TvSeriesLibraryEntry): TvSeriesListItemDto {
  return {
    id: entry.id,
    title: entry.title,
    tmdbId: entry.tmdbId,
    monitored: entry.monitored,
    qualityProfileId: entry.qualityProfileId,
    qualityProfileName: entry.qualityProfileName,
    posterUrl: entry.posterUrl,
    status: entry.status,
    network: entry.network,
    firstAiredAt: entry.firstAiredAt?.toISOString() ?? null,
    stats: entry.stats,
    bestQuality: entry.bestQuality,
  };
}

/** Serializes the detail surface: the list-item shape plus seasons tree. */
export function toSeriesDetailDto(row: TvSeriesDetailRow): TvSeriesDetailDto {
  return {
    ...toSeriesListItemDto({
      ...row.series,
      stats: row.stats,
      bestQuality: row.bestQuality,
    }),
    overview: row.series.overview,
    path: row.series.path,
    seasons: groupSeasons(row.episodes),
  };
}

export function createTvSeriesStore(db: MediarrDb): TvSeriesStore {
  // Built per query so constructing the store never touches ctx.db — the
  // module builds it eagerly at router creation (same as the calendar store).
  function seriesBase() {
    return db
      .select({
        id: schema.tvSeries.id,
        title: schema.tvSeries.title,
        tmdbId: schema.tvSeries.tmdbId,
        monitored: schema.tvSeries.monitored,
        qualityProfileId: schema.tvSeries.qualityProfileId,
        qualityProfileName: schema.qualityProfiles.name,
        overview: schema.tvSeries.overview,
        posterUrl: schema.tvSeries.posterUrl,
        status: schema.tvSeries.status,
        network: schema.tvSeries.network,
        firstAiredAt: schema.tvSeries.firstAiredAt,
        path: schema.tvSeries.path,
      })
      .from(schema.tvSeries)
      // The shared profile table (#205): the join also pins the module, so
      // a cross-module id — reachable only through manual DB edits — can
      // never surface another module's profile name.
      .leftJoin(
        schema.qualityProfiles,
        and(
          eq(schema.tvSeries.qualityProfileId, schema.qualityProfiles.id),
          eq(schema.qualityProfiles.module, 'tv'),
        ),
      );
  }

  async function episodeStatRows(seriesId?: string): Promise<TvSeriesEpisodeStatRow[]> {
    const query = db
      .select({
        seriesId: schema.tvSeasons.seriesId,
        airDate: schema.tvEpisodes.airDate,
        mediaItemId: schema.tvEpisodes.mediaItemId,
        filePath: schema.tvEpisodes.filePath,
        quality: schema.tvEpisodes.quality,
      })
      .from(schema.tvEpisodes)
      .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id));
    if (seriesId === undefined) {
      return query;
    }
    return query.where(eq(schema.tvSeasons.seriesId, seriesId));
  }

  return {
    async listSeries(now) {
      const seriesRows = await seriesBase().orderBy(asc(schema.tvSeries.title));
      const statRows = await episodeStatRows();
      const stats = aggregateEpisodeStatsBySeries(statRows, now);
      // The badge groups the slots per series and lets pickBestQuality
      // apply the one ranking rule (files-only, never-guessed).
      const slotsBySeries = new Map<string, { quality: unknown; hasFile: boolean }[]>();
      for (const row of statRows) {
        const bucket = slotsBySeries.get(row.seriesId);
        const input = {
          quality: row.quality,
          hasFile: row.mediaItemId !== null || row.filePath !== null,
        };
        if (bucket === undefined) {
          slotsBySeries.set(row.seriesId, [input]);
        } else {
          bucket.push(input);
        }
      }
      return seriesRows.map((row) => ({
        ...row,
        stats: stats.get(row.id) ?? emptyStats(),
        bestQuality: pickBestQuality(slotsBySeries.get(row.id) ?? []),
      }));
    },

    async getSeriesDetail(id, now) {
      const [series] = await seriesBase().where(eq(schema.tvSeries.id, id)).limit(1);
      if (series === undefined) {
        return null;
      }
      const stats =
        aggregateEpisodeStatsBySeries(await episodeStatRows(id), now).get(id) ?? emptyStats();
      const episodes = await db
        .select({
          episodeId: schema.tvEpisodes.id,
          seasonNumber: schema.tvSeasons.seasonNumber,
          episodeNumber: schema.tvEpisodes.episodeNumber,
          title: schema.tvEpisodes.title,
          airDate: schema.tvEpisodes.airDate,
          stillUrl: schema.tvEpisodes.stillUrl,
          mediaItemId: schema.tvEpisodes.mediaItemId,
          filePath: schema.tvEpisodes.filePath,
          quality: schema.tvEpisodes.quality,
        })
        .from(schema.tvEpisodes)
        .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
        .where(eq(schema.tvSeasons.seriesId, id))
        .orderBy(asc(schema.tvSeasons.seasonNumber));
      return {
        series,
        stats,
        bestQuality: pickBestQuality(
          episodes.map((row) => ({
            quality: row.quality,
            hasFile: row.mediaItemId !== null || row.filePath !== null,
          })),
        ),
        episodes,
      };
    },
  };
}