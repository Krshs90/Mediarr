import type { TvMetadataSearchHit } from '@mediarr/shared';
import type { TvMetadataProvider } from './types.js';
import { TvMetadataError } from './types.js';
import type { TvRefreshStore, TvSeriesMetadataValues } from './refresh-store.js';

/**
 * Future-episode metadata refresh (issue #103): fills air dates (and titles/
 * stills) for tracked episodes from the metadata provider, so the calendar
 * (#102) can show upcoming episodes and episodes that air without a file
 * become "missing" the moment they pass.
 *
 * Scope: monitored series with a provider id only — unmonitored or unmatched
 * series never burn provider quota. Provider values are write-through but
 * never destructive: a null from the provider leaves an existing value
 * alone. Episodes whose local row is a multi-episode range ("5-6") are
 * skipped rather than double-tracked as individual numbers; the import
 * engine owns range rows.
 *
 * Title-only resolution (issue #107): the run starts by matching monitored
 * series without a provider id — one search per series, adopted only when
 * the hit set is unambiguous — so a newly adopted id refreshes in the same
 * run. Ambiguous titles stay unmatched for the manual lookup flow that
 * lands with slice F (#28).
 *
 * Series-metadata backfill (issue #123): each matched series' provider
 * details also write the series-level columns (posterUrl, overview, status,
 * network, firstAiredAt) that nothing populated before — the fields ride
 * the getSeries call the sweep already makes, write-through and never
 * destructive like the episode refresh. The series title stays untouched:
 * the import engine owns it.
 */

export interface TvMetadataRefreshSummary {
  seriesRefreshed: number;
  /** Provider said the series is gone, or the provider failed for it. */
  seriesFailed: number;
  /**
   * Series whose row received at least one provider value this run
   * (issue #123 backfill): poster/overview/status/network/firstAired.
   */
  seriesMetadataUpdated: number;
  /** Title-only series that adopted a provider id (#107). */
  seriesMatched: number;
  /**
   * Title-only series that stayed unmatched (#107): no search hits, an
   * ambiguous hit set, an adoption conflict, or a provider failure during
   * the search.
   */
  seriesUnresolved: number;
  seasonsCreated: number;
  /** Episodes the provider knows about that we had no row for. */
  episodesCreated: number;
  /** Existing rows refreshed with non-null provider values. */
  episodesUpdated: number;
  /** Provider episodes whose local row is a range that covers them. */
  episodesSkipped: number;
  /** File-less provider-created episodes purged because the current match omits them (#359). */
  episodesPurged: number;
}

/**
 * The unambiguous-match rule decided on #107: a single search hit is the
 * match, and so is exactly one case-insensitive exact-title hit among
 * several results (the other hits being variant spellings/sequels). No
 * hits, multiple candidates, or multiple exact titles stay unmatched —
 * a wrong-series adoption is worse than waiting for the manual flow.
 */
export function pickUnambiguousMatch(title: string, hits: TvMetadataSearchHit[]): number | null {
  if (hits.length === 0) {
    return null;
  }
  const normalized = title.trim().toLowerCase();
  const exacts = hits.filter((hit) => hit.title.trim().toLowerCase() === normalized);
  if (exacts.length === 1) {
    return exacts[0]?.tmdbId ?? null;
  }
  if (hits.length === 1) {
    return hits[0]?.tmdbId ?? null;
  }
  return null;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const RANGE = /^(\d+)-(\d+)$/;

/**
 * Provider air dates are YYYY-MM-DD strings (or null). Invalid dates are
 * treated as unknown — a calendar entry with a broken date is worse than
 * none.
 */
export function toAirDate(value: string | null): Date | null {
  if (value === null || !DATE_ONLY.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  // Round-trip rejects calendar-invalid dates like 2026-02-30.
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return null;
  }
  return parsed;
}

function coveredByRange(episodeNumbers: Iterable<string>, target: string): boolean {
  for (const existing of episodeNumbers) {
    const match = RANGE.exec(existing);
    if (match && Number(match[1]) <= Number(target) && Number(target) <= Number(match[2])) {
      return true;
    }
  }
  return false;
}

export async function runTvMetadataRefresh(
  store: TvRefreshStore,
  provider: TvMetadataProvider,
): Promise<TvMetadataRefreshSummary> {
  const summary: TvMetadataRefreshSummary = {
    seriesRefreshed: 0,
    seriesFailed: 0,
    seriesMetadataUpdated: 0,
    seriesMatched: 0,
    seriesUnresolved: 0,
    seasonsCreated: 0,
    episodesCreated: 0,
    episodesUpdated: 0,
    episodesSkipped: 0,
    episodesPurged: 0,
  };

  // Phase 1 (issue #107): resolve title-only monitored series first, so an
  // adopted id refreshes in the same run — phase 2 re-lists identified
  // series. One search per series; ambiguous or failed matches leave the
  // series title-only and never block the sweep.
  const unmatched = await store.listUnmatchedMonitoredSeries();
  for (const row of unmatched) {
    try {
      const hits = await provider.searchSeries(row.title);
      const tmdbId = pickUnambiguousMatch(row.title, hits);
      if (tmdbId !== null && (await store.adoptSeriesTmdbId(row.id, tmdbId))) {
        summary.seriesMatched += 1;
      } else {
        summary.seriesUnresolved += 1;
      }
    } catch (error) {
      // A search failure leaves the series title-only like any ambiguous
      // result; the same isolation rule as the sweep applies.
      if (error instanceof TvMetadataError) {
        summary.seriesUnresolved += 1;
        continue;
      }
      throw error;
    }
  }

  const series = await store.listMonitoredIdentifiedSeries();
  for (const tracked of series) {
    try {
      const meta = await provider.getSeries(tracked.tmdbId);
      if (meta === null) {
        summary.seriesFailed += 1;
        continue;
      }
      // Series-level backfill (issue #123): write the fields the provider
      // reports, never the ones it doesn't — same write-through rule as the
      // episode refresh below.
      const seriesValues: TvSeriesMetadataValues = {};
      if (meta.posterUrl !== null) seriesValues.posterUrl = meta.posterUrl;
      if (meta.overview !== null) seriesValues.overview = meta.overview;
      if (meta.status !== null) seriesValues.status = meta.status;
      if (meta.network !== null) seriesValues.network = meta.network;
      const firstAired = toAirDate(meta.firstAiredAt);
      if (firstAired !== null) seriesValues.firstAiredAt = firstAired;
      if (Object.keys(seriesValues).length > 0) {
        await store.updateSeriesMetadata(tracked.id, seriesValues);
        summary.seriesMetadataUpdated += 1;
      }
      const keepBySeason = new Map<number, Set<string>>();
      for (const seasonRef of meta.seasons) {
        let season = await store.findSeason(tracked.id, seasonRef.seasonNumber);
        if (season === null) {
          season = await store.createSeason(tracked.id, seasonRef.seasonNumber);
          summary.seasonsCreated += 1;
        }
        const episodes = await provider.getSeasonEpisodes(tracked.tmdbId, seasonRef.seasonNumber);
        const keepNumbers = new Set<string>();
        keepBySeason.set(seasonRef.seasonNumber, keepNumbers);
        const local = await store.listEpisodes(season.id);
        const localByNumber = new Map(local.map((row) => [row.episodeNumber, row]));
        // Array, not a live iterator: coveredByRange runs per episode and a
        // Map keys iterator would be exhausted after the first check.
        const allNumbers = [...localByNumber.keys()];
        // No episodes for a season the provider says has some is a gap in
        // its answer, not a removal: keep everything we track there.
        if (episodes.length === 0 && seasonRef.episodeCount > 0) {
          for (const number of allNumbers) {
            keepNumbers.add(number);
          }
        }

        for (const episode of episodes) {
          const episodeNumber = String(episode.episodeNumber);
          keepNumbers.add(episodeNumber);
          const airDate = toAirDate(episode.airDate);
          const existing = localByNumber.get(episodeNumber);
          if (existing !== undefined) {
            // Write-through, never destructive: only non-null provider
            // values touch the row.
            const values: { title?: string; airDate?: Date; stillUrl?: string } = {};
            if (episode.title !== null) values.title = episode.title;
            if (airDate !== null) values.airDate = airDate;
            if (episode.stillUrl !== null) values.stillUrl = episode.stillUrl;
            if (Object.keys(values).length > 0) {
              await store.updateEpisodeMetadata(existing.id, values);
              summary.episodesUpdated += 1;
            }
            continue;
          }
          if (coveredByRange(allNumbers, episodeNumber)) {
            summary.episodesSkipped += 1;
            continue;
          }
          await store.insertEpisode({
            seasonId: season.id,
            episodeNumber,
            title: episode.title,
            airDate,
            stillUrl: episode.stillUrl,
            providerCreated: true,
            // Season 0 is specials (Sonarr convention); leave them unmonitored
            // so the wanted sweep does not auto-search extras (#297).
            ...(seasonRef.seasonNumber === 0 ? { monitored: false } : {}),
          });
          summary.episodesCreated += 1;
        }
      }
      // Every season fetched cleanly: drop file-less provider-created rows
      // from a previous match that are absent from the current one (#359).
      // Guard on meta.seasons.length > 0 so an empty response never wipes rows;
      // the season loop above does the same for a single empty season.
      if (meta.seasons.length > 0) {
        summary.episodesPurged += await store.purgeStaleProviderEpisodes(
          tracked.id,
          tracked.tmdbId,
          keepBySeason,
        );
      }
      summary.seriesRefreshed += 1;
    } catch (error) {
      // One series' provider failure never aborts the sweep — same isolation
      // pattern as the library-sync and health jobs. Anything that isn't a
      // provider failure is a bug and fails the job loudly.
      if (error instanceof TvMetadataError) {
        summary.seriesFailed += 1;
        continue;
      }
      throw error;
    }
  }

  return summary;
}