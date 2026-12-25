import { z } from 'zod';
import { BOOK_QUALITY, type BookQuality, type IndexerRelease } from '@mediarr/shared';
import { meetsProfile, parseBookReleaseQuality } from '@mediarr/module-books';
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
import type { BookWantedRow, BookWantedStore } from './store.js';

/**
 * Wanted-book auto-search (#176): the automatic half of the books
 * acquisition chain — the books-side mirror of the wanted-album sweep
 * (#161). Missing books are searched through the indexer fan-out at
 * mediaType 'books', filtered to releases that name BOTH the author and
 * the book title (books' one-title two-entity match), comply with the
 * author's quality profile, and aren't already grabbed — then the best
 * candidate is pushed through the same parameterized grab service the
 * manual flow uses. The book's scope rides on the grab row itself
 * (#176); there is no mapping table.
 *
 * Below-cutoff auto-upgrades are deliberately out (the documented
 * limitation #29/#145/#161 share): cutoff-unmet upgrades stay manual via
 * the /wanted list + release search.
 */

/** The sweep's cadence — the worker's job scheduler registers this (#176). */
export const BOOK_WANTED_SEARCH_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Most books searched per sweep. Bounded so a large backlog can't hammer
 * the indexers; never-searched books sort first, so the budget rotates
 * through the backlog across sweeps instead of starving behind a block of
 * unmatchable releases.
 */
export const BOOK_WANTED_SEARCH_BUDGET = 10;

/** How long a book waits before the sweep searches it again. */
export const BOOK_WANTED_SEARCH_COOLDOWN_MS = 6 * 60 * 60 * 1000;

/** A failed grab keeps its release guid out of auto-search for this long — transient client failures deserve a retry. */
export const BOOK_FAILED_GRAB_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** Per-book search-result cap fed into the filter. */
const SEARCH_RESULT_LIMIT = 25;

export interface BookWantedSearchDeps {
  wantedStore: BookWantedStore;
  grabStore: Pick<
    DownloadGrabStore,
    'grabsByGuids' | 'inFlightBookIds' | 'recentlyImportedBookIds'
  >;
  grabService: Pick<GrabService, 'grab'>;
  indexerSearch: Pick<IndexerSearchService, 'search'>;
  /** The early bail: no enabled indexer means nothing to search. */
  indexerStore: Pick<IndexerStore, 'list'>;
  profileStore: Pick<QualityProfileStore, 'getById' | 'getDefault'>;
}

export type BookWantedSearchLogger = Pick<Logger, 'warn'>;

export interface BookWantedSearchSummary {
  /** Books selected for this sweep (after dedupe and the budget). */
  candidates: number;
  searched: number;
  grabbed: number;
  /** Books skipped because they have no usable quality profile. */
  skipped: number;
  /** Per-book failures (search or grab) — one bad book never sinks the sweep. */
  errors: number;
}

function parseProfileQualities(value: unknown): BookQuality[] | null {
  const parsed = z.array(BOOK_QUALITY).safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The author's profile allow-list, cached per sweep. Readarr assigns
 * profiles per author (#45), so the cache keys on the author's assignment
 * — a backlog of one author's books reads the profile once. A deleted
 * profile falls the author back to the default (the set-null FK), and an
 * unparseable stored list is corruption — the sweep skips rather than
 * grabbing against a profile it can't read. Null means unusable.
 */
async function resolveProfileQualities(
  deps: BookWantedSearchDeps,
  cache: Map<string, BookQuality[] | null>,
  book: BookWantedRow,
): Promise<BookQuality[] | null> {
  const cacheKey = book.authorQualityProfileId ?? 'default';
  const cached = cache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  const row =
    book.authorQualityProfileId !== null
      ? await deps.profileStore.getById(book.authorQualityProfileId)
      : await deps.profileStore.getDefault();
  const effective =
    row ?? (book.authorQualityProfileId !== null ? await deps.profileStore.getDefault() : null);
  const qualities = effective === null ? null : parseProfileQualities(effective.qualities);
  cache.set(cacheKey, qualities);
  return qualities;
}

/**
 * Searches one book and grabs the best compliant release, if any. The
 * match is the two-entity rule (#161's, reused): a release that doesn't
 * name both the author and the book title is never auto-grabbed, the same
 * never-guess posture the exact-title sweeps use — adapted to books'
 * one-title two-entity shape instead of parsing boundaries out of release
 * titles. There is no year rule: editions, reissues and reprints of a
 * tracked book are legitimate grabs (a 2012 edition of a 1937 book is not
 * a "remake").
 */
async function searchAndGrab(
  deps: BookWantedSearchDeps,
  book: BookWantedRow,
  qualities: BookQuality[],
  now: Date,
): Promise<boolean> {
  // The query shape book indexers answer best (#46's panel guidance):
  // "author title".
  const query = `${book.authorName} ${book.bookTitle}`;
  const response = await deps.indexerSearch.search({
    query,
    mediaType: 'books',
    limit: SEARCH_RESULT_LIMIT,
  });
  const guids = response.results
    .map((release) => release.guid)
    .filter((guid): guid is string => guid !== null);
  const existing = await deps.grabStore.grabsByGuids('books', guids);

  let best: IndexerRelease | null = null;
  for (const release of response.results) {
    if (!isGrabbableLink(release.downloadUrl)) {
      continue;
    }
    if (!releaseCarriesNames(release.title, [book.authorName, book.bookTitle])) {
      continue;
    }
    // Quality-profile enforcement (#145's posture): an ungraded release
    // never auto-grabs — manual grabs bypass this (the user's judgment),
    // the sweep never guesses.
    if (!meetsProfile(parseBookReleaseQuality(release.title), qualities)) {
      continue;
    }
    // Guid dedupe: a sent or imported grab is never re-grabbed; a failed
    // grab blocks its guid only inside the cooldown, an expired one for
    // good. Guid-less releases can't be deduped — the book's own state
    // (files, in-flight grab) is the guard there.
    if (
      release.guid !== null &&
      isGuidBlocked(existing.get(release.guid), now, BOOK_FAILED_GRAB_COOLDOWN_MS)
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
    bookId: book.bookId,
  });
  return true;
}

export async function runBookWantedSearch(
  deps: BookWantedSearchDeps,
  logger: BookWantedSearchLogger,
): Promise<BookWantedSearchSummary> {
  const summary: BookWantedSearchSummary = {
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

  const cooldownBefore = new Date(now.getTime() - BOOK_WANTED_SEARCH_COOLDOWN_MS);
  // Left out in the query, before its limit: dropped afterwards, they would
  // hold their place at the front of the queue and block everything behind
  // them (#389). Two kinds: books with a grab in flight, and the #294 shield —
  // a book whose import landed recently, while the library has not caught
  // up. In-flight is read first, so a grab that finishes importing between
  // the two reads shows up in the second.
  const inFlight = await deps.grabStore.inFlightBookIds();
  const recentlyImported = await deps.grabStore.recentlyImportedBookIds(
    new Date(now.getTime() - RECENT_IMPORT_GRAB_WINDOW_MS),
  );
  const targets = await deps.wantedStore.listWanted(
    cooldownBefore,
    BOOK_WANTED_SEARCH_BUDGET,
    new Set([...inFlight, ...recentlyImported]),
  );
  summary.candidates = targets.length;

  // One profile read per distinct author assignment, cached for the sweep.
  const profileCache = new Map<string, BookQuality[] | null>();
  const searchedIds: string[] = [];
  for (const book of targets) {
    try {
      const qualities = await resolveProfileQualities(deps, profileCache, book);
      if (qualities === null) {
        summary.skipped += 1;
        logger.warn(
          { bookId: book.bookId },
          'Books wanted search skipped a book: no usable quality profile',
        );
        continue;
      }
      searchedIds.push(book.bookId);
      if (await searchAndGrab(deps, book, qualities, now)) {
        summary.grabbed += 1;
      }
      summary.searched += 1;
    } catch (error) {
      // One bad book never sinks the sweep; the cooldown keeps the next
      // attempt from hammering whatever failed.
      summary.errors += 1;
      logger.warn(
        { bookId: book.bookId, code: searchErrorCode(error) },
        'Books wanted search failed for a book',
      );
    }
  }

  await deps.wantedStore.markSearched(searchedIds, now);
  return summary;
}