import {
  parseEpisodePath,
  parseQuality,
  parseSeriesTitle,
  type FilenameParseReason,
} from './filename.js';
import type { TvImportItemRow, TvImportStore } from './store.js';

/**
 * TV library import engine (issue #88): turns synced media-server episode
 * items (walker details, issue #86) into tv_series/tv_seasons/tv_episodes
 * rows. Filename parsing (#87) is the fallback when the server didn't
 * report numbering itself.
 *
 * Attribution order per item:
 *   1. series — the series-level TMDB id first (issue #278: read from the
 *      synced SERIES item — an episode item's own ProviderIds.Tmdb is its
 *      EPISODE id, which is not the series id), then exact title; created
 *      only when neither matches. With the opt-in filename→series
 *      attribution (#98), a filename-derived title is tried before a bare
 *      create when the server reported no series.
 *   2. numbering — walker seasonNumber/episodeNumber first, then filename.
 *      A walker range (episodeNumberEnd, #285) covers every number in it,
 *      unless the filename lists its episodes one by one ("S01E01E03").
 * Items that can't be attributed are reported with a static reason code,
 * never guessed and never silently dropped.
 *
 * Repair (issue #278): the engine used to write an episode's TMDB id onto
 * newly created series rows, so auto-match skipped them as "already
 * matched". After the item loop, a row whose id is the own id of one of its
 * episode items is corrected to its title's synced series-item id — unless
 * another row already holds the target (the unique index on tmdb_id) — so
 * installs that ran the old engine heal on their next import. Any other
 * differing id is left alone: it may be a match the user picked by hand
 * (#131), and the import must never undo that.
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
  /** Series rows whose TMDB id was corrected from a synced series item (#278). */
  seriesIdRepaired: number;
  /** Rows written (multi-episode files write one row per episode number). */
  episodesWritten: number;
  /** Rows whose file link was cleared: their item no longer covers them (#285). */
  episodesUnlinked: number;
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

/**
 * The item's TMDB provider id. On a SERIES item this is the series-level
 * id (issue #278); episode items carry their own episode-level id, which
 * the engine reads only as evidence for the repair, never for attribution.
 */
function providerTmdbId(details: Record<string, unknown>): number | null {
  const providerIds = details.providerIds;
  if (typeof providerIds !== 'object' || providerIds === null) {
    return null;
  }
  return asIdNumber((providerIds as Record<string, unknown>).Tmdb);
}

/** An attributed item, held back until every item's episodes are known. */
interface ResolvedItem {
  item: TvImportItemRow;
  filePath: string;
  seasonId: string;
  episodes: number[];
}

function episodeKey(seasonId: string, episode: number | string): string {
  return `${seasonId}:${episode}`;
}

/**
 * The episodes a walker range covers (#285). Jellyfin reports only the
 * first and last number, so "S01E01E03" arrives as 1–3 although episode 2
 * isn't in the file. The filename tells a list from a range, so when it
 * agrees with the server on season, first and last, its numbers are used.
 */
function expandWalkerRange(
  filePath: string,
  season: number,
  first: number,
  last: number,
): number[] {
  const parsed = parseEpisodePath(filePath);
  if (
    parsed.kind === 'parsed' &&
    parsed.seasonNumber === season &&
    parsed.episodes[0] === first &&
    parsed.episodes.at(-1) === last
  ) {
    return parsed.episodes;
  }
  const episodes: number[] = [];
  for (let episode = first; episode <= last; episode++) {
    episodes.push(episode);
  }
  return episodes;
}

export async function runTvImport(
  store: TvImportStore,
  options: TvImportOptions = {},
): Promise<TvImportSummary> {
  const items = await store.listEpisodeItems();
  // Issue #278: map title → series-level TMDB id from the synced series
  // items. First wins on a repeated title (the store's title lookups are
  // first-wins too); a remake title collision is ambiguous, so it is
  // never guessed twice.
  const seriesItemTmdbByTitle = new Map<string, number>();
  for (const seriesItem of await store.listSeriesItems()) {
    const tmdbId = providerTmdbId(seriesItem.details ?? {});
    if (tmdbId !== null && !seriesItemTmdbByTitle.has(seriesItem.title)) {
      seriesItemTmdbByTitle.set(seriesItem.title, tmdbId);
    }
  }

  // Episode items' own TMDB ids per series title: the only ids the old
  // engine could have leaked onto a series row, so the repair's evidence.
  const episodeTmdbIdsByTitle = new Map<string, Set<number>>();

  let seriesCreated = 0;
  let seriesMatched = 0;
  let seriesIdRepaired = 0;
  let episodesWritten = 0;
  let episodesGraded = 0;
  let seriesAttributedFromFilename = 0;
  let attributed = 0;
  const unparsed: TvImportSummary['unparsed'] = [];
  const resolved: ResolvedItem[] = [];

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

    const episodeTmdbId = providerTmdbId(details);
    if (episodeTmdbId !== null) {
      const known = episodeTmdbIdsByTitle.get(seriesTitle) ?? new Set<number>();
      known.add(episodeTmdbId);
      episodeTmdbIdsByTitle.set(seriesTitle, known);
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
        episodes = expandWalkerRange(filePath, walkerSeason, walkerEpisode, walkerEpisodeEnd);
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

    // Series: the series-level TMDB id first (issue #278 — from the synced
    // series item, never the episode's own id), exact title second, create
    // as last resort.
    const seriesTmdbId = seriesItemTmdbByTitle.get(seriesTitle) ?? null;
    let seriesId: string | null = null;
    if (seriesTmdbId !== null) {
      if (!seriesByTmdb.has(seriesTmdbId)) {
        seriesByTmdb.set(seriesTmdbId, (await store.findSeriesByTmdbId(seriesTmdbId))?.id ?? null);
      }
      seriesId = seriesByTmdb.get(seriesTmdbId) ?? null;
    }
    if (seriesId === null) {
      if (!seriesByTitle.has(seriesTitle)) {
        seriesByTitle.set(seriesTitle, (await store.findSeriesByTitle(seriesTitle))?.id ?? null);
      }
      seriesId = seriesByTitle.get(seriesTitle) ?? null;
    }
    if (seriesId === null) {
      seriesId = (await store.createSeries({ title: seriesTitle, tmdbId: seriesTmdbId })).id;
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

    resolved.push({ item, filePath, seasonId, episodes });
    attributed += 1;
    if (attributedFromFilename) {
      seriesAttributedFromFilename += 1;
    }
  }

  // An episode with a file of its own belongs to that file: a multi-episode
  // file that also covers it must not take the row over (#285).
  const ownFile = new Set<string>();
  for (const { seasonId, episodes } of resolved) {
    const [only] = episodes;
    if (episodes.length === 1 && only !== undefined) {
      ownFile.add(episodeKey(seasonId, only));
    }
  }

  const coveredByItem = new Map<string, Set<string>>();
  for (const { item, filePath, seasonId, episodes } of resolved) {
    const covered = new Set<string>();
    coveredByItem.set(item.id, covered);

    // Quality is file-level (issue #110): every row from one file shares
    // the parsed result. Unparseable filenames write null — never guessed.
    const quality = parseQuality(filePath);

    // Multi-episode files write one row per episode number, all linked to
    // the same file.
    for (const [index, episode] of episodes.entries()) {
      const key = episodeKey(seasonId, episode);
      if (episodes.length > 1 && ownFile.has(key)) {
        continue;
      }
      covered.add(key);
      await store.upsertEpisode({
        seasonId,
        episodeNumber: String(episode),
        // The item has one title, the first episode's; the others keep
        // theirs, or get it from the metadata refresh.
        title: index === 0 ? item.title : null,
        mediaItemId: item.id,
        filePath,
        quality,
      });
      episodesWritten += 1;
      if (quality !== null) {
        episodesGraded += 1;
      }
    }
  }

  // A corrected numbering leaves rows of the old one linked to the item;
  // they would look downloaded forever (#285). Items this run couldn't
  // attribute are left alone. This runs before the id repair below, which
  // purges a wrong match's episodes only when they have no file.
  const stale = (await store.listEpisodeLinks()).filter((row) => {
    const covered = coveredByItem.get(row.mediaItemId);
    return covered !== undefined && !covered.has(episodeKey(row.seasonId, row.episodeNumber));
  });
  await store.clearEpisodeFiles(stale.map((row) => row.id));
  const episodesUnlinked = stale.length;

  // Repair (issue #278): rows the old engine created carry the TMDB id of
  // one of their episodes. That id showing up on the title's episode items
  // proves the leak; an id from anywhere else may be the user's own match
  // and stays. Rows with no id, or no series-item anchor, are left alone —
  // never guessed.
  for (const row of await store.listSeriesRows()) {
    if (row.tmdbId === null) {
      continue;
    }
    const target = seriesItemTmdbByTitle.get(row.title) ?? null;
    if (target === null || target === row.tmdbId) {
      continue;
    }
    if (episodeTmdbIdsByTitle.get(row.title)?.has(row.tmdbId) !== true) {
      continue;
    }
    if (await store.repairSeriesTmdbId(row.id, row.tmdbId, target)) {
      seriesIdRepaired += 1;
    }
  }

  return {
    itemsScanned: items.length,
    seriesCreated,
    seriesMatched,
    seriesIdRepaired,
    episodesWritten,
    episodesUnlinked,
    episodesGraded,
    seriesAttributedFromFilename,
    unparsed,
    parseSuccessRate:
      items.length === 0 ? null : Math.round((attributed / items.length) * 1000) / 1000,
  };
}