import {
  parseEpisodePath,
  parseQuality,
  parseSeriesTitle,
  type FilenameParseReason,
} from './filename.js';
import type { TvImportStore } from './store.js';

/**
 * TV library import engine (issue #88): turns synced media-server episode
 * items (walker details, issue #86) into tv_series/tv_seasons/tv_episodes
 * rows. Filename parsing (#87) is the fallback when the server didn't
 * report numbering itself.
 *
 * Attribution order per item:
 *   1. series — provider id (Jellyfin ProviderIds.Tmdb) first, then exact
 *      title; created only when neither matches. With the opt-in
 *      filename→series attribution (#98), a filename-derived title is
 *      tried before a bare create when the server reported no series.
 *   2. numbering — walker seasonNumber/episodeNumber first, then filename.
 * Items that can't be attributed are reported with a static reason code,
 * never guessed and never silently dropped.
 */

export type TvUnparsedReason = 'no_file' | 'no_series' | FilenameParseReason;

export interface TvImportOptions {
  /**
   * Opt-in filename→series attribution (issue #98): when an item carries
   * no series title from the media server, derive one from the filename
   * prefix before the episode token. Default off — without it the engine
   * behaves exactly as before the option existed.
   */
  filenameSeriesAttribution?: boolean;
}

export interface TvImportSummary {
  itemsScanned: number;
  seriesCreated: number;
  seriesMatched: number;
  /** Rows written (multi-episode files write one row per episode number). */
  episodesWritten: number;
  /** Written rows whose filename yielded a parseable quality (issue #110). */
  episodesGraded: number;
  /** Items whose series came from the filename fallback (#98, opt-in). */
  seriesAttributedFromFilename: number;
  /** Static reason codes only — item ids, never paths or filenames. */
  unparsed: Array<{ itemId: string; reason: TvUnparsedReason }>;
  /** Fraction of scanned items successfully attributed; null when nothing scanned. */
  parseSuccessRate: number | null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Provider ids arrive as JSON numbers or numeric strings depending on server. */
function asIdNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value;
  }
  if (typeof value === 'string' && value !== '') {
    const parsed = Number(value);
    if (Number.isInteger(parsed)) {
      return parsed;
    }
  }
  return null;
}

function providerTmdbId(details: Record<string, unknown>): number | null {
  const providerIds = details.providerIds;
  if (typeof providerIds !== 'object' || providerIds === null) {
    return null;
  }
  return asIdNumber((providerIds as Record<string, unknown>).Tmdb);
}

export async function runTvImport(
  store: TvImportStore,
  options: TvImportOptions = {},
): Promise<TvImportSummary> {
  const items = await store.listEpisodeItems();

  let seriesCreated = 0;
  let seriesMatched = 0;
  let episodesWritten = 0;
  let episodesGraded = 0;
  let seriesAttributedFromFilename = 0;
  let attributed = 0;
  const unparsed: TvImportSummary['unparsed'] = [];

  // Lookahead caches keep re-imports of the same series/season to one query.
  const seriesByTmdb = new Map<number, string | null>();
  const seriesByTitle = new Map<string, string | null>();
  const seasonCache = new Map<string, string | null>();

  for (const item of items) {
    const details = item.details ?? {};

    const filePath = asString(details.filePath);
    if (filePath === null) {
      unparsed.push({ itemId: item.id, reason: 'no_file' });
      continue;
    }
    let seriesTitle = asString(details.seriesTitle);
    let attributedFromFilename = false;
    if (seriesTitle === null && options.filenameSeriesAttribution === true) {
      // Opt-in fallback (#98): the filename prefix before the episode
      // token stands in for a missing parent series. Media-server data
      // always wins; a fixed library layout never reaches this branch.
      const derived = parseSeriesTitle(filePath);
      if (derived !== null) {
        seriesTitle = derived;
        attributedFromFilename = true;
      }
    }
    if (seriesTitle === null) {
      unparsed.push({ itemId: item.id, reason: 'no_series' });
      continue;
    }

    // Numbering: walker data wins; filename parsing is the fallback.
    const walkerSeason = typeof details.seasonNumber === 'number' ? details.seasonNumber : null;
    const walkerEpisode = typeof details.episodeNumber === 'number' ? details.episodeNumber : null;
    const walkerEpisodeEnd =
      typeof details.episodeNumberEnd === 'number' ? details.episodeNumberEnd : null;
    let seasonNumber: number;
    let episodes: number[];
    if (walkerSeason !== null && walkerEpisode !== null) {
      seasonNumber = walkerSeason;
      if (
        walkerEpisodeEnd !== null &&
        walkerEpisodeEnd > walkerEpisode &&
        walkerEpisodeEnd - walkerEpisode <= 50
      ) {
        episodes = [];
        for (let ep = walkerEpisode; ep <= walkerEpisodeEnd; ep++) {
          episodes.push(ep);
        }
      } else {
        episodes = [walkerEpisode];
      }
    } else {
      const parsed = parseEpisodePath(filePath);
      if (parsed.kind === 'unparsed') {
        unparsed.push({ itemId: item.id, reason: parsed.reason });
        continue;
      }
      seasonNumber = parsed.seasonNumber;
      episodes = parsed.episodes;
    }

    // Series: provider id first, exact title second, create as last resort.
    const tmdbId = providerTmdbId(details);
    let seriesId: string | null = null;
    if (tmdbId !== null) {
      if (!seriesByTmdb.has(tmdbId)) {
        seriesByTmdb.set(tmdbId, (await store.findSeriesByTmdbId(tmdbId))?.id ?? null);
      }
      seriesId = seriesByTmdb.get(tmdbId) ?? null;
    }
    if (seriesId === null) {
      if (!seriesByTitle.has(seriesTitle)) {
        seriesByTitle.set(seriesTitle, (await store.findSeriesByTitle(seriesTitle))?.id ?? null);
      }
      seriesId = seriesByTitle.get(seriesTitle) ?? null;
    }
    if (seriesId === null) {
      seriesId = (await store.createSeries({ title: seriesTitle, tmdbId })).id;
      seriesByTitle.set(seriesTitle, seriesId);
      seriesCreated += 1;
    } else {
      seriesMatched += 1;
    }

    // Season: find-or-create, cached per series+season.
    const seasonKey = `${seriesId}:${seasonNumber}`;
    if (!seasonCache.has(seasonKey)) {
      const existing = await store.findSeason(seriesId, seasonNumber);
      seasonCache.set(
        seasonKey,
        existing !== null ? existing.id : (await store.createSeason(seriesId, seasonNumber)).id,
      );
    }
    const seasonId = seasonCache.get(seasonKey) ?? null;
    if (seasonId === null) {
      unparsed.push({ itemId: item.id, reason: 'no_series' });
      continue;
    }

    // Quality is file-level (issue #110): every row from one file shares
    // the parsed result. Unparseable filenames write null — never guessed.
    const quality = parseQuality(filePath);

    // Multi-episode files write one row per episode number, all linked to
    // the same file.
    for (const episode of episodes) {
      await store.upsertEpisode({
        seasonId,
        episodeNumber: String(episode),
        title: item.title,
        mediaItemId: item.id,
        filePath,
        quality,
      });
      episodesWritten += 1;
      if (quality !== null) {
        episodesGraded += 1;
      }
    }
    attributed += 1;
    if (attributedFromFilename) {
      seriesAttributedFromFilename += 1;
    }
  }

  return {
    itemsScanned: items.length,
    seriesCreated,
    seriesMatched,
    episodesWritten,
    episodesGraded,
    seriesAttributedFromFilename,
    unparsed,
    parseSuccessRate:
      items.length === 0 ? null : Math.round((attributed / items.length) * 1000) / 1000,
  };
}