import { z } from 'zod';
import { QUALITY, type IndexerRelease, type TvQuality } from '@mediarr/shared';
import {
  meetsProfile,
  parseMovieQuality,
  parseMovieTitle,
  parseMovieYear,
} from '@mediarr/module-movies';
import { isGrabbableLink, type GrabService } from '../grabs/service.js';
import {
  isGuidBlocked,
  pickBetterRelease,
  searchErrorCode,
  titlesMatch,
} from '../grabs/release-selection.js';
import { RECENT_IMPORT_GRAB_WINDOW_MS, type DownloadGrabStore } from '../grabs/store.js';
import type { IndexerSearchService } from '../indexers/search.js';
import type { IndexerStore } from '../indexers/store.js';
import type { Logger } from '../lib/logger.js';
import type { QualityProfileStore } from '../quality-profiles/store.js';
import type { MovieWantedRow, MovieWantedStore } from './store.js';

/**
 * Wanted-movie auto-search (#145): the automatic half of the movie
 * acquisition chain — the movie-side mirror of the wanted-episode sweep
 * (#29). Missing movies are searched through the indexer fan-out at
 * mediaType 'movies', filtered to releases that name the movie (the year
 * rule blocks remakes), comply with the movie's quality profile, and
 * aren't already grabbed — then the best candidate is pushed through the
 * same parameterized grab service the manual flow uses. The movie's scope
 * rides on the grab row itself (#145); there is no mapping table.
 *
 * Below-cutoff auto-upgrades are deliberately out (the slice's documented
 * limitation): Radarr-style upgrades stay manual via the /wanted list +
 * release search, consistent with #29 leaving episode upgrades out.
 */

/** The sweep's cadence — the worker's job scheduler registers this (#145). */
export const MOVIE_WANTED_SEARCH_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Most movies searched per sweep. Bounded so a large backlog can't hammer
 * the indexers; never-searched movies sort first, so the budget rotates
 * through the backlog across sweeps instead of starving behind a block of
 * unmatchable releases.
 */
export const MOVIE_WANTED_SEARCH_BUDGET = 10;

/** How long a movie waits before the sweep searches it again. */
export const MOVIE_WANTED_SEARCH_COOLDOWN_MS = 6 * 60 * 60 * 1000;

/** A failed grab keeps its release guid out of auto-search for this long — transient client failures deserve a retry. */
export const MOVIE_FAILED_GRAB_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** Per-movie search-result cap fed into the filter. */
const SEARCH_RESULT_LIMIT = 25;

export interface MovieWantedSearchDeps {
  wantedStore: MovieWantedStore;
  grabStore: Pick<
    DownloadGrabStore,
    'grabsByGuids' | 'inFlightMovieIds' | 'recentlyImportedMovieIds'
  >;
  grabService: Pick<GrabService, 'grab'>;
  indexerSearch: Pick<IndexerSearchService, 'search'>;
  /** The early bail: no enabled indexer means nothing to search. */
  indexerStore: Pick<IndexerStore, 'list'>;
  profileStore: Pick<QualityProfileStore, 'getById' | 'getDefault'>;
}

export type MovieWantedSearchLogger = Pick<Logger, 'warn'>;

export interface MovieWantedSearchSummary {
  /** Movies selected for this sweep (after dedupe and the budget). */
  candidates: number;
  searched: number;
  grabbed: number;
  /** Movies skipped because they have no usable quality profile. */
  skipped: number;
  /** Per-movie failures (search or grab) — one bad movie never sinks the sweep. */
  errors: number;
}

function parseProfileQualities(value: unknown): TvQuality[] | null {
  const parsed = z.array(QUALITY).safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The movie's profile allow-list, cached per sweep. A deleted profile
 * falls the movie back to the default (the set-null FK), and an
 * unparseable stored list is corruption — the sweep skips rather than
 * grabbing against a profile it can't read. Null means unusable.
 */
async function resolveProfileQualities(
  deps: MovieWantedSearchDeps,
  cache: Map<string, TvQuality[] | null>,
  movie: MovieWantedRow,
): Promise<TvQuality[] | null> {
  const cached = cache.get(movie.movieId);
  if (cached !== undefined) {
    return cached;
  }
  const row =
    movie.qualityProfileId !== null
      ? await deps.profileStore.getById(movie.qualityProfileId)
      : await deps.profileStore.getDefault();
  const effective =
    row ?? (movie.qualityProfileId !== null ? await deps.profileStore.getDefault() : null);
  const qualities = effective === null ? null : parseProfileQualities(effective.qualities);
  cache.set(movie.movieId, qualities);
  return qualities;
}

/**
 * Searches one movie and grabs the best compliant release, if any. The
 * parsers are the movies module's own (#144) — a release that can't be
 * parsed to this movie is never auto-grabbed, the same never-guess
 * posture the library attribution uses.
 */
async function searchAndGrab(
  deps: MovieWantedSearchDeps,
  movie: MovieWantedRow,
  qualities: TvQuality[],
  now: Date,
): Promise<boolean> {
  // The query shape the movie release-search uses (#38): "Title (Year)",
  // the year omitted when unknown.
  const query = movie.year === null ? movie.title : `${movie.title} (${movie.year})`;
  const response = await deps.indexerSearch.search({
    query,
    mediaType: 'movies',
    limit: SEARCH_RESULT_LIMIT,
  });
  const guids = response.results
    .map((release) => release.guid)
    .filter((guid): guid is string => guid !== null);
  const existing = await deps.grabStore.grabsByGuids('movies', guids);

  let best: IndexerRelease | null = null;
  for (const release of response.results) {
    if (!isGrabbableLink(release.downloadUrl)) {
      continue;
    }
    if (!titlesMatch(parseMovieTitle(release.title), movie.title)) {
      continue;
    }
    // The year rule (#145): a release that parses a year must carry the
    // movie's year — remakes (Ocean's Eleven 1960/2001, King Kong
    // 1933/2005) never collide. Year-less scene releases match on title
    // alone: requiring a year token would make most real releases
    // ungrabable (the documented remake trade-off).
    const releaseYear = parseMovieYear(release.title);
    if (releaseYear !== null && movie.year !== null && releaseYear !== movie.year) {
      continue;
    }
    // Quality-profile enforcement (#145, the #110 posture): an ungraded
    // release never auto-grabs — manual grabs bypass this (the user's
    // judgment), the sweep never guesses.
    if (!meetsProfile(parseMovieQuality(release.title), qualities)) {
      continue;
    }
    // Guid dedupe: a sent or imported grab is never re-grabbed; a failed
    // grab blocks its guid only inside the cooldown, an expired one for
    // good. Guid-less releases can't be deduped — the movie's own state
    // (file, in-flight grab) is the guard there.
    if (
      release.guid !== null &&
      isGuidBlocked(existing.get(release.guid), now, MOVIE_FAILED_GRAB_COOLDOWN_MS)
    ) {
      continue;
    }
    best = pickBetterRelease(best, release);
  }

  if (best === null) {
    return false;
  }
  await deps.grabService.grab({
    title: best.title,
    downloadUrl: best.downloadUrl,
    guid: best.guid,
    size: best.size,
    seeders: best.seeders,
    category: best.category,
    movieId: movie.movieId,
  });
  return true;
}

export async function runMovieWantedSearch(
  deps: MovieWantedSearchDeps,
  logger: MovieWantedSearchLogger,
): Promise<MovieWantedSearchSummary> {
  const summary: MovieWantedSearchSummary = {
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

  const cooldownBefore = new Date(now.getTime() - MOVIE_WANTED_SEARCH_COOLDOWN_MS);
  // Left out in the query, before its limit: dropped afterwards, they would
  // hold their place at the front of the queue and block everything behind
  // them (#389). Two kinds: movies with a grab in flight, and the #294 shield —
  // a movie whose import landed recently, while the library has not caught
  // up. In-flight is read first, so a grab that finishes importing between
  // the two reads shows up in the second.
  const inFlight = await deps.grabStore.inFlightMovieIds();
  const recentlyImported = await deps.grabStore.recentlyImportedMovieIds(
    new Date(now.getTime() - RECENT_IMPORT_GRAB_WINDOW_MS),
  );
  const targets = await deps.wantedStore.listWanted(
    cooldownBefore,
    MOVIE_WANTED_SEARCH_BUDGET,
    new Set([...inFlight, ...recentlyImported]),
  );
  summary.candidates = targets.length;

  // One profile read per distinct movie, cached for the sweep.
  const profileCache = new Map<string, TvQuality[] | null>();
  const searchedIds: string[] = [];
  for (const movie of targets) {
    try {
      const qualities = await resolveProfileQualities(deps, profileCache, movie);
      if (qualities === null) {
        summary.skipped += 1;
        logger.warn({ movieId: movie.movieId }, 'Movie wanted search skipped a movie: no usable quality profile');
        continue;
      }
      searchedIds.push(movie.movieId);
      if (await searchAndGrab(deps, movie, qualities, now)) {
        summary.grabbed += 1;
      }
      summary.searched += 1;
    } catch (error) {
      // One bad movie never sinks the sweep; the cooldown keeps the next
      // attempt from hammering whatever failed.
      summary.errors += 1;
      logger.warn(
        { movieId: movie.movieId, code: searchErrorCode(error) },
        'Movie wanted search failed for a movie',
      );
    }
  }

  await deps.wantedStore.markSearched(searchedIds, now);
  return summary;
}