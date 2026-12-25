import { z } from 'zod';
import { MUSIC_QUALITY, type IndexerRelease, type MusicQuality } from '@mediarr/shared';
import { meetsProfile, parseMusicReleaseQuality } from '@mediarr/module-music';
import { isGrabbableLink, type GrabService } from '../grabs/service.js';
import {
  isGuidBlocked,
  pickBetterRelease,
  releaseCarriesNames,
  searchErrorCode,
} from '../grabs/release-selection.js';
import { RECENT_IMPORT_GRAB_WINDOW_MS, type DownloadGrabStore } from '../grabs/store.js';
import type { IndexerSearchService } from '../indexers/search.js';
import type { IndexerStore } from '../indexers/store.js';
import type { Logger } from '../lib/logger.js';
import type { QualityProfileStore } from '../quality-profiles/store.js';
import type { MusicWantedRow, MusicWantedStore } from './store.js';

/**
 * Wanted-album auto-search (#161): the automatic half of the music
 * acquisition chain — the music-side mirror of the wanted-movie sweep
 * (#145). Incomplete albums are searched through the indexer fan-out at
 * mediaType 'music', filtered to releases that name BOTH the artist and
 * the album (music's one-title two-entity match), comply with the
 * artist's quality profile, and aren't already grabbed — then the best
 * candidate is pushed through the same parameterized grab service the
 * manual flow uses. The album's scope rides on the grab row itself
 * (#161); there is no mapping table.
 *
 * Below-cutoff auto-upgrades are deliberately out (the documented
 * limitation #29/#145 share): cutoff-unmet upgrades stay manual via the
 * /wanted list + release search.
 */

/** The sweep's cadence — the worker's job scheduler registers this (#161). */
export const MUSIC_WANTED_SEARCH_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Most albums searched per sweep. Bounded so a large backlog can't hammer
 * the indexers; never-searched albums sort first, so the budget rotates
 * through the backlog across sweeps instead of starving behind a block of
 * unmatchable releases.
 */
export const MUSIC_WANTED_SEARCH_BUDGET = 10;

/** How long an album waits before the sweep searches it again. */
export const MUSIC_WANTED_SEARCH_COOLDOWN_MS = 6 * 60 * 60 * 1000;

/** A failed grab keeps its release guid out of auto-search for this long — transient client failures deserve a retry. */
export const MUSIC_FAILED_GRAB_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** Per-album search-result cap fed into the filter. */
const SEARCH_RESULT_LIMIT = 25;

export interface MusicWantedSearchDeps {
  wantedStore: MusicWantedStore;
  grabStore: Pick<
    DownloadGrabStore,
    'grabsByGuids' | 'inFlightAlbumIds' | 'recentlyImportedAlbumIds'
  >;
  grabService: Pick<GrabService, 'grab'>;
  indexerSearch: Pick<IndexerSearchService, 'search'>;
  /** The early bail: no enabled indexer means nothing to search. */
  indexerStore: Pick<IndexerStore, 'list'>;
  profileStore: Pick<QualityProfileStore, 'getById' | 'getDefault'>;
}

export type MusicWantedSearchLogger = Pick<Logger, 'warn'>;

export interface MusicWantedSearchSummary {
  /** Albums selected for this sweep (after dedupe and the budget). */
  candidates: number;
  searched: number;
  grabbed: number;
  /** Albums skipped because they have no usable quality profile. */
  skipped: number;
  /** Per-album failures (search or grab) — one bad album never sinks the sweep. */
  errors: number;
}

function parseProfileQualities(value: unknown): MusicQuality[] | null {
  const parsed = z.array(MUSIC_QUALITY).safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The artist's profile allow-list, cached per sweep. Lidarr assigns
 * profiles per artist (#41), so the cache keys on the artist's assignment
 * — a backlog of one artist's albums reads the profile once. A deleted
 * profile falls the artist back to the default (the set-null FK), and an
 * unparseable stored list is corruption — the sweep skips rather than
 * grabbing against a profile it can't read. Null means unusable.
 */
async function resolveProfileQualities(
  deps: MusicWantedSearchDeps,
  cache: Map<string, MusicQuality[] | null>,
  album: MusicWantedRow,
): Promise<MusicQuality[] | null> {
  const cacheKey = album.artistQualityProfileId ?? 'default';
  const cached = cache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  const row =
    album.artistQualityProfileId !== null
      ? await deps.profileStore.getById(album.artistQualityProfileId)
      : await deps.profileStore.getDefault();
  const effective =
    row ?? (album.artistQualityProfileId !== null ? await deps.profileStore.getDefault() : null);
  const qualities = effective === null ? null : parseProfileQualities(effective.qualities);
  cache.set(cacheKey, qualities);
  return qualities;
}

/**
 * Searches one album and grabs the best compliant release, if any. The
 * match is the two-entity rule (#161): a release that doesn't name both
 * the artist and the album is never auto-grabbed, the same never-guess
 * posture the exact-title sweeps use — adapted to music's one-title
 * two-entity shape instead of parsing boundaries out of release titles.
 * There is no year rule: reissues and editions of a tracked album are
 * legitimate grabs (a 1990 reissue of a 1973 album is not a "remake").
 */
async function searchAndGrab(
  deps: MusicWantedSearchDeps,
  album: MusicWantedRow,
  qualities: MusicQuality[],
  now: Date,
): Promise<boolean> {
  // The query shape music indexers answer best (#42's panel guidance):
  // "artist album".
  const query = `${album.artistName} ${album.albumTitle}`;
  const response = await deps.indexerSearch.search({
    query,
    mediaType: 'music',
    limit: SEARCH_RESULT_LIMIT,
  });
  const guids = response.results
    .map((release) => release.guid)
    .filter((guid): guid is string => guid !== null);
  const existing = await deps.grabStore.grabsByGuids('music', guids);

  let best: IndexerRelease | null = null;
  for (const release of response.results) {
    if (!isGrabbableLink(release.downloadUrl)) {
      continue;
    }
    if (!releaseCarriesNames(release.title, [album.artistName, album.albumTitle])) {
      continue;
    }
    // Quality-profile enforcement (#145's posture): an ungraded release
    // never auto-grabs — manual grabs bypass this (the user's judgment),
    // the sweep never guesses.
    if (!meetsProfile(parseMusicReleaseQuality(release.title), qualities)) {
      continue;
    }
    // Guid dedupe: a sent or imported grab is never re-grabbed; a failed
    // grab blocks its guid only inside the cooldown, an expired one for
    // good. Guid-less releases can't be deduped — the album's own state
    // (files, in-flight grab) is the guard there.
    if (
      release.guid !== null &&
      isGuidBlocked(existing.get(release.guid), now, MUSIC_FAILED_GRAB_COOLDOWN_MS)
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
    albumId: album.albumId,
  });
  return true;
}

export async function runMusicWantedSearch(
  deps: MusicWantedSearchDeps,
  logger: MusicWantedSearchLogger,
): Promise<MusicWantedSearchSummary> {
  const summary: MusicWantedSearchSummary = {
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

  const cooldownBefore = new Date(now.getTime() - MUSIC_WANTED_SEARCH_COOLDOWN_MS);
  // Left out in the query, before its limit: dropped afterwards, they would
  // hold their place at the front of the queue and block everything behind
  // them (#389). Two kinds: albums with a grab in flight, and the #294 shield —
  // an album whose import landed recently, while the library has not caught
  // up. In-flight is read first, so a grab that finishes importing between
  // the two reads shows up in the second.
  const inFlight = await deps.grabStore.inFlightAlbumIds();
  const recentlyImported = await deps.grabStore.recentlyImportedAlbumIds(
    new Date(now.getTime() - RECENT_IMPORT_GRAB_WINDOW_MS),
  );
  const targets = await deps.wantedStore.listWanted(
    cooldownBefore,
    MUSIC_WANTED_SEARCH_BUDGET,
    new Set([...inFlight, ...recentlyImported]),
  );
  summary.candidates = targets.length;

  // One profile read per distinct artist assignment, cached for the sweep.
  const profileCache = new Map<string, MusicQuality[] | null>();
  const searchedIds: string[] = [];
  for (const album of targets) {
    try {
      const qualities = await resolveProfileQualities(deps, profileCache, album);
      if (qualities === null) {
        summary.skipped += 1;
        logger.warn(
          { albumId: album.albumId },
          'Music wanted search skipped an album: no usable quality profile',
        );
        continue;
      }
      searchedIds.push(album.albumId);
      if (await searchAndGrab(deps, album, qualities, now)) {
        summary.grabbed += 1;
      }
      summary.searched += 1;
    } catch (error) {
      // One bad album never sinks the sweep; the cooldown keeps the next
      // attempt from hammering whatever failed.
      summary.errors += 1;
      logger.warn(
        { albumId: album.albumId, code: searchErrorCode(error) },
        'Music wanted search failed for an album',
      );
    }
  }

  await deps.wantedStore.markSearched(searchedIds, now);
  return summary;
}