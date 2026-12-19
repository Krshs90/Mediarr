import { z } from 'zod';
import { QUALITY, type IndexerRelease, type TvQuality } from '@mediarr/shared';
import { meetsProfile, parseEpisodePath, parseQuality, parseSeriesTitle } from '@mediarr/module-tv';
import { isGrabbableLink, type GrabService } from '../grabs/service.js';
import type { DownloadGrabStore } from '../grabs/store.js';
import type { IndexerSearchService } from '../indexers/search.js';
import type { IndexerStore } from '../indexers/store.js';
import type { Logger } from '../lib/logger.js';
import type { QualityProfileStore } from '../quality-profiles/store.js';
import type { TvWantedEpisodeRow, TvWantedStore } from './store.js';

/**
 * Wanted-episode auto-search (#29): the automatic half of the TV
 * acquisition chain. Missing episodes are searched through the indexer
 * fan-out, filtered to releases that name the series and episode, comply
 * with the series' quality profile, and aren't already grabbed — then the
 * best candidate is pushed through the same grab service the manual flow
 * uses, with the episode recorded as the grab's in-flight scope.
 */

/** The sweep's cadence — the worker's job scheduler registers this (#29). */
export const TV_WANTED_SEARCH_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Most episodes searched per sweep. Bounded so a large backlog can't
 * hammer the indexers; never-searched episodes sort first, so the budget
 * rotates through the backlog across sweeps instead of starving behind a
 * block of unmatchable releases.
 */
export const TV_WANTED_SEARCH_BUDGET = 10;

/** How long an episode waits before the sweep searches it again. */
export const TV_WANTED_SEARCH_COOLDOWN_MS = 6 * 60 * 60 * 1000;

/** A failed grab keeps its release guid out of auto-search for this long — transient client failures deserve a retry. */
export const TV_FAILED_GRAB_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** Per-episode search-result cap fed into the filter. */
const SEARCH_RESULT_LIMIT = 25;

/**
 * Single-episode rows only: episode numbers are text ("5-6" ranges), and
 * a range can't be addressed by an SxxExx query — those stay manual grabs.
 */
const SINGLE_EPISODE_PATTERN = /^\d+$/;

export interface TvWantedSearchDeps {
  wantedStore: TvWantedStore;
  grabStore: Pick<DownloadGrabStore, 'grabsByGuids' | 'inFlightEpisodeIds'>;
  grabService: Pick<GrabService, 'grab'>;
  indexerSearch: Pick<IndexerSearchService, 'search'>;
  /** The early bail: no enabled indexer means nothing to search. */
  indexerStore: Pick<IndexerStore, 'list'>;
  profileStore: Pick<QualityProfileStore, 'getById' | 'getDefault'>;
}

export type TvWantedSearchLogger = Pick<Logger, 'warn'>;

export interface TvWantedSearchSummary {
  /** Episodes selected for this sweep (after dedupe and the budget). */
  candidates: number;
  searched: number;
  grabbed: number;
  /** Episodes skipped because their series has no usable quality profile. */
  skipped: number;
  /** Per-episode failures (search or grab) — one bad episode never sinks the sweep. */
  errors: number;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Title comparison for release matching: case- and punctuation-insensitive. */
function normalizeTitle(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function titlesMatch(candidate: string | null, seriesTitle: string): boolean {
  return candidate !== null && normalizeTitle(candidate) === normalizeTitle(seriesTitle);
}

/**
 * Best-release selection (#29): most seeders wins, ties go to the larger
 * file, then a deterministic title order. Sonarr's selection is richer
 * (preferred words, custom formats); this is the v1 rule — deterministic
 * for tests and never arbitrary.
 */
function pickBetterRelease(
  current: IndexerRelease | null,
  candidate: IndexerRelease,
): IndexerRelease {
  if (current === null) {
    return candidate;
  }
  const candidateSeeds = candidate.seeders ?? -1;
  const currentSeeds = current.seeders ?? -1;
  if (candidateSeeds !== currentSeeds) {
    return candidateSeeds > currentSeeds ? candidate : current;
  }
  const candidateSize = candidate.size ?? -1;
  const currentSize = current.size ?? -1;
  if (candidateSize !== currentSize) {
    return candidateSize > currentSize ? candidate : current;
  }
  return candidate.title < current.title ? candidate : current;
}

/**
 * Static reason code for a per-episode failure: the search and grab
 * services carry static codes; anything else is an internal fault.
 */
function searchErrorCode(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' ? code : 'internal_error';
}

function parseProfileQualities(value: unknown): TvQuality[] | null {
  const parsed = z.array(QUALITY).safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The series' profile allow-list, cached per sweep. A deleted profile
 * falls the series back to the default (the set-null FK), and an
 * unparseable stored list is corruption — the sweep skips rather than
 * grabbing against a profile it can't read. Null means unusable.
 */
async function resolveProfileQualities(
  deps: TvWantedSearchDeps,
  cache: Map<string, TvQuality[] | null>,
  episode: TvWantedEpisodeRow,
): Promise<TvQuality[] | null> {
  const cached = cache.get(episode.seriesId);
  if (cached !== undefined) {
    return cached;
  }
  const row =
    episode.qualityProfileId !== null
      ? await deps.profileStore.getById(episode.qualityProfileId)
      : await deps.profileStore.getDefault();
  const effective =
    row ?? (episode.qualityProfileId !== null ? await deps.profileStore.getDefault() : null);
  const qualities = effective === null ? null : parseProfileQualities(effective.qualities);
  cache.set(episode.seriesId, qualities);
  return qualities;
}

/**
 * Searches one episode and grabs the best compliant release, if any. The
 * parsers are the import engine's own (#87/#98) — a release that can't be
 * parsed to this series and episode is never auto-grabbed, the same
 * never-guess posture the library attribution uses.
 */
async function searchAndGrab(
  deps: TvWantedSearchDeps,
  episode: TvWantedEpisodeRow,
  qualities: TvQuality[],
  now: Date,
): Promise<boolean> {
  // The budget filter admits single-episode rows only, so the number is safe.
  const targetEpisode = Number(episode.episodeNumber);
  const query = `${episode.seriesTitle} S${pad2(episode.seasonNumber)}E${pad2(targetEpisode)}`;
  const response = await deps.indexerSearch.search({
    query,
    mediaType: 'tv',
    limit: SEARCH_RESULT_LIMIT,
  });
  const guids = response.results
    .map((release) => release.guid)
    .filter((guid): guid is string => guid !== null);
  const existing = await deps.grabStore.grabsByGuids('tv', guids);

  let best: IndexerRelease | null = null;
  for (const release of response.results) {
    if (!isGrabbableLink(release.downloadUrl)) {
      continue;
    }
    const parsed = parseEpisodePath(release.title);
    if (parsed.kind !== 'parsed') {
      continue;
    }
    if (parsed.seasonNumber !== episode.seasonNumber) {
      continue;
    }
    if (!parsed.episodes.includes(targetEpisode)) {
      continue;
    }
    if (!titlesMatch(parseSeriesTitle(release.title), episode.seriesTitle)) {
      continue;
    }
    // Quality-profile enforcement (#110): an ungraded release never
    // auto-grabs — manual grabs bypass this (the user's judgment), the
    // sweep never guesses.
    if (!meetsProfile(parseQuality(release.title), qualities)) {
      continue;
    }
    // Guid dedupe: a sent or imported grab is never re-grabbed; a failed
    // grab blocks its guid only inside the cooldown. Guid-less releases
    // can't be deduped — the episode's own state (file, in-flight grab)
    // is the guard there.
    if (release.guid !== null) {
      const verdict = existing.get(release.guid);
      if (
        verdict !== undefined &&
        (verdict.status !== 'failed' ||
          now.getTime() - verdict.createdAt.getTime() < TV_FAILED_GRAB_COOLDOWN_MS)
      ) {
        continue;
      }
    }
    best = pickBetterRelease(best, release);
  }

  if (best === null) {
    return false;
  }
  await deps.grabService.grab(
    {
      title: best.title,
      downloadUrl: best.downloadUrl,
      guid: best.guid,
      size: best.size,
      seeders: best.seeders,
      category: best.category,
      seriesId: episode.seriesId,
    },
    { episodeIds: [episode.episodeId] },
  );
  return true;
}

export async function runTvWantedSearch(
  deps: TvWantedSearchDeps,
  logger: TvWantedSearchLogger,
): Promise<TvWantedSearchSummary> {
  const summary: TvWantedSearchSummary = {
    candidates: 0,
    searched: 0,
    grabbed: 0,
    skipped: 0,
    errors: 0,
  };
  const now = new Date();

  // No enabled indexer means nothing to search — bail before querying.
  const enabledIndexers = (await deps.indexerStore.list()).filter((row) => row.enabled);
  if (enabledIndexers.length === 0) {
    return summary;
  }

  const cooldownBefore = new Date(now.getTime() - TV_WANTED_SEARCH_COOLDOWN_MS);
  // Over-fetch: the SQL limit applies before the in-flight and
  // single-episode filters, so pull extra and slice to the budget after.
  const rows = await deps.wantedStore.listWanted(
    now,
    cooldownBefore,
    TV_WANTED_SEARCH_BUDGET * 4,
  );
  const inFlight = await deps.grabStore.inFlightEpisodeIds();
  const targets = rows
    .filter(
      (row) => SINGLE_EPISODE_PATTERN.test(row.episodeNumber) && !inFlight.has(row.episodeId),
    )
    .slice(0, TV_WANTED_SEARCH_BUDGET);
  summary.candidates = targets.length;

  // One profile read per distinct series, cached for the sweep.
  const profileCache = new Map<string, TvQuality[] | null>();
  const searchedIds: string[] = [];
  for (const episode of targets) {
    try {
      const qualities = await resolveProfileQualities(deps, profileCache, episode);
      if (qualities === null) {
        summary.skipped += 1;
        logger.warn({ seriesId: episode.seriesId }, 'TV wanted search skipped an episode: no usable quality profile');
        continue;
      }
      searchedIds.push(episode.episodeId);
      if (await searchAndGrab(deps, episode, qualities, now)) {
        summary.grabbed += 1;
      }
      summary.searched += 1;
    } catch (error) {
      // One bad episode never sinks the sweep; the cooldown keeps the next
      // attempt from hammering whatever failed.
      summary.errors += 1;
      logger.warn(
        { episodeId: episode.episodeId, code: searchErrorCode(error) },
        'TV wanted search failed for an episode',
      );
    }
  }

  await deps.wantedStore.markSearched(searchedIds, now);
  return summary;
}