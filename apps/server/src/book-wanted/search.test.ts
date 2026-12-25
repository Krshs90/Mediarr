import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type {
  BookGrabRequest,
  IndexerRelease,
  MovieGrabRequest,
  MusicGrabRequest,
  TvGrabRequest,
} from '@mediarr/shared';
import type { DownloadGrabRowWithClient, GrabVerdict } from '../grabs/store.js';
import type { IndexerRow } from '../indexers/store.js';
import type { QualityProfileRow } from '../quality-profiles/store.js';
import {
  BOOK_FAILED_GRAB_COOLDOWN_MS,
  BOOK_WANTED_SEARCH_BUDGET,
  runBookWantedSearch,
  type BookWantedSearchDeps,
} from './search.js';
import type { BookWantedRow } from './store.js';

/**
 * The wanted-book sweep (#176) against fakes — no Postgres, no indexers,
 * no download clients. The books-side mirror of the wanted-album suite
 * (#161): the enabled-indexer bail, the search budget, the
 * in-flight filter, author-level profile resolution (assigned → default
 * fallback, corruption skip, per-author caching), the release filters
 * (grabbable link, the two-entity name check, the quality-profile
 * compliance, guid dedupe with the failed cooldown), best-release
 * selection, per-book error isolation, and the markSearched scope.
 *
 * Books-specific postures the music suite doesn't carry: the match is
 * author + book title (Readarr's one-title two-entity shape), and there
 * is no year rule — editions, reissues and reprints of a tracked book are
 * legitimate grabs (a 2012 edition of a 1937 book is not a "remake").
 */

const BOOK_ID = '33333333-3333-4333-8333-333333333333';
const PROFILE_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_PROFILE_ID = '44444444-4444-4444-8444-444444444445';
const DEFAULT_PROFILE_ID = '55555555-5555-4555-8555-555555555555';
const CLIENT_ID = '66666666-6666-4666-8666-666666666666';

const MAGNET =
  'magnet:?xt=urn:btih:ab12cd34ef56ab12cd34ef56ab12&tr=http://tracker.example/announce';

/** EPUB — grades clean and satisfies the default profile below. */
const TITLE_OK = 'Andy Weir - The Martian (2011) [EPUB]';
/** A second release group; same parse, distinct title for tie-breaks. */
const TITLE_OK_ALT = 'Andy Weir - The Martian (2011) [EPUB] - RSR';
/** MOBI — parses but fails an EPUB-only profile. */
const TITLE_MOBI = 'Andy Weir - The Martian (2011) [MOBI]';
/** A different book by the same author — the book title is absent. */
const TITLE_OTHER_BOOK = 'Andy Weir - Project Hail Mary (2021) [EPUB]';
/** The book title only — the author is absent (a one-entity release). */
const TITLE_BOOK_ONLY = 'The Martian (2011) [EPUB]';
/** The substring trap: "the martians" must not match "The Martian". */
const TITLE_SUBSTRING_TRAP = 'Andy Weir - The Martians (2011) [EPUB]';
/** A later edition — the differing edition/year tokens are no obstacle (#176). */
const TITLE_REISSUE = 'Andy Weir - The Martian 10th Anniversary Edition [EPUB]';
/** No format token — the sweep never guesses (#45's posture). */
const TITLE_UNGRADED = 'Andy Weir - The Martian (2011)';

function bookRow(overrides: Partial<BookWantedRow> = {}): BookWantedRow {
  return {
    bookId: randomUUID(),
    bookTitle: 'The Martian',
    authorName: 'Andy Weir',
    authorQualityProfileId: PROFILE_ID,
    lastWantedSearchAt: null,
    ...overrides,
  };
}

function release(overrides: Partial<IndexerRelease> = {}): IndexerRelease {
  return {
    title: TITLE_OK,
    size: 1024,
    seeders: 5,
    leechers: 0,
    downloadUrl: MAGNET,
    guid: 'guid-1',
    category: 7020,
    ...overrides,
  };
}

function indexerRow(overrides: Partial<IndexerRow> = {}): IndexerRow {
  return {
    id: 'idx-1',
    name: 'Indexer',
    protocol: 'torznab',
    definition: null,
    baseUrl: 'http://indexer.example',
    apiKey: 'cipher',
    categories: [7020],
    enabled: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    health: null,
    ...overrides,
  };
}

/** The default assigned profile: EPUB only. */
function profileRow(overrides: Partial<QualityProfileRow> = {}): QualityProfileRow {
  return {
    id: PROFILE_ID,
    module: 'books',
    name: 'EPUB only',
    isDefault: false,
    qualities: [{ format: 'epub' }],
    upgradeAllowed: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function makeGrabRow(
  request: TvGrabRequest | MovieGrabRequest | MusicGrabRequest | BookGrabRequest,
): DownloadGrabRowWithClient {
  return {
    id: 'grab-1',
    moduleId: 'books',
    // The sweep only ever grabs book requests; the union parameter exists
    // because the fake implements the parameterized grab service (#176).
    seriesId: 'seriesId' in request ? request.seriesId : null,
    movieId: 'movieId' in request ? request.movieId : null,
    albumId: 'albumId' in request ? request.albumId : null,
    bookId: 'bookId' in request ? request.bookId : null,
    title: request.title,
    downloadUrl: request.downloadUrl,
    guid: request.guid ?? null,
    size: request.size ?? null,
    seeders: request.seeders ?? null,
    category: request.category ?? null,
    clientId: CLIENT_ID,
    torrentId: 'torrent-1',
    status: 'sent',
    reason: null,
    rootFolderId: null,
    createdAt: new Date('2026-12-18T00:00:00Z'),
    clientName: 'Home',
  };
}

interface HarnessOptions {
  wanted?: BookWantedRow[];
  indexers?: IndexerRow[];
  /** Static result list, or a per-query function. */
  searchResults?: IndexerRelease[] | ((query: string) => IndexerRelease[]);
  inFlight?: Set<string>;
  /** The #294 shield input: ids with an imported grab inside the window. */
  recentlyImported?: Set<string>;
  grabsByGuids?: Map<string, GrabVerdict>;
  /** undefined → a working assigned profile; null → getById returns null. */
  profile?: QualityProfileRow | null;
  defaultProfile?: QualityProfileRow | null;
  grabError?: Error;
}

function createHarness(options: HarnessOptions = {}) {
  const listWantedLimits: number[] = [];
  const markSearchedCalls: string[][] = [];
  const searchRequests: Array<{ query: string; mediaType: string; limit?: number }> = [];
  const grabsByGuidsModules: string[] = [];
  const grabsByGuidsGuids: string[][] = [];
  const grabCalls: Array<{
    request: TvGrabRequest | MovieGrabRequest | MusicGrabRequest | BookGrabRequest;
    episodeIds?: string[];
  }> = [];
  const profileGetCalls: string[] = [];

  const deps: BookWantedSearchDeps = {
    wantedStore: {
      async listWanted(_cooldownBefore, limit, excludeIds) {
        listWantedLimits.push(limit);
        // Like the store: excluded first, then limited.
        return (options.wanted ?? []).filter((row) => !excludeIds.has(row.bookId)).slice(0, limit);
      },
      async markSearched(bookIds) {
        markSearchedCalls.push([...bookIds]);
      },
    },
    grabStore: {
      async grabsByGuids(moduleId, guids) {
        grabsByGuidsModules.push(moduleId);
        grabsByGuidsGuids.push([...guids]);
        return options.grabsByGuids ?? new Map();
      },
      async inFlightBookIds() {
        return options.inFlight ?? new Set<string>();
      },
      async recentlyImportedBookIds() {
        return options.recentlyImported ?? new Set<string>();
      },
    },
    grabService: {
      async grab(request, grabOptions) {
        grabCalls.push({ request, episodeIds: grabOptions?.episodeIds });
        if (options.grabError) {
          throw options.grabError;
        }
        return makeGrabRow(request);
      },
    },
    indexerSearch: {
      async search(request) {
        searchRequests.push({
          query: request.query,
          mediaType: request.mediaType,
          limit: request.limit,
        });
        const results =
          typeof options.searchResults === 'function'
            ? options.searchResults(request.query)
            : (options.searchResults ?? []);
        return { results, errors: [] };
      },
    },
    indexerStore: {
      async list() {
        return options.indexers ?? [indexerRow()];
      },
    },
    profileStore: {
      async getById(id) {
        profileGetCalls.push(id);
        return options.profile === undefined ? profileRow({ id }) : options.profile;
      },
      async getDefault() {
        return options.defaultProfile ?? null;
      },
    },
  };

  return {
    deps,
    listWantedLimits,
    markSearchedCalls,
    searchRequests,
    grabsByGuidsModules,
    grabsByGuidsGuids,
    grabCalls,
    profileGetCalls,
  };
}

const logger = { warn: vi.fn() };

describe('runBookWantedSearch — gating and budget', () => {
  it('bails before querying when no indexer is enabled', async () => {
    const h = createHarness({
      indexers: [indexerRow({ enabled: false })],
      wanted: [bookRow()],
    });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary).toEqual({ candidates: 0, searched: 0, grabbed: 0, skipped: 0, errors: 0 });
    // The bail happens before listWanted, so the backlog is untouched.
    expect(h.listWantedLimits).toHaveLength(0);
    expect(h.searchRequests).toHaveLength(0);
    expect(h.markSearchedCalls).toEqual([]);
  });

  it('asks the store for one budget of candidates', async () => {
    const wanted = Array.from({ length: BOOK_WANTED_SEARCH_BUDGET + 5 }, (_, index) =>
      bookRow({ bookId: `book-${index}` }),
    );
    const h = createHarness({ wanted, searchResults: [] });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(h.listWantedLimits).toEqual([BOOK_WANTED_SEARCH_BUDGET]);
    expect(summary.candidates).toBe(BOOK_WANTED_SEARCH_BUDGET);
    expect(h.searchRequests).toHaveLength(BOOK_WANTED_SEARCH_BUDGET);
  });

  it('excludes books with an in-flight grab', async () => {
    const inFlight = bookRow({ bookId: 'book-inflight' });
    const eligible = bookRow({ bookId: 'book-ok' });
    const h = createHarness({
      wanted: [inFlight, eligible],
      inFlight: new Set(['book-inflight']),
      searchResults: [],
    });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    expect(h.searchRequests[0]!.query).toBe('Andy Weir The Martian');
  });

  it('reaches the queue behind a large in-flight batch (#389)', async () => {
    const waiting = Array.from({ length: 40 }, () => bookRow());
    const eligible = bookRow();
    const h = createHarness({
      wanted: [...waiting, eligible],
      inFlight: new Set(waiting.map((row) => row.bookId)),
      searchResults: [],
    });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    expect(h.markSearchedCalls).toEqual([[eligible.bookId]]);
  });

  it('does not re-grab a book whose import lands between the two reads (#389)', async () => {
    const row = bookRow();
    const h = createHarness({ wanted: [row], searchResults: [release()] });
    let imported = false;
    const readThenImport = (visible: boolean) => {
      imported = true;
      return new Set(visible ? [row.bookId] : []);
    };
    h.deps.grabStore.inFlightBookIds = async () => readThenImport(!imported);
    h.deps.grabStore.recentlyImportedBookIds = async () => readThenImport(imported);
    expect(await runBookWantedSearch(h.deps, logger)).toMatchObject({ candidates: 0, grabbed: 0 });
  });

  it('does not re-grab a book whose import landed recently — the #294 shield', async () => {
    // The #294 window: the import placed the files, the media server has
    // not scanned them yet, so the book still looks missing once the
    // cooldown expires — the shield must keep the sweep off it.
    const imported = bookRow({ bookId: 'book-imported' });
    const eligible = bookRow({ bookId: 'book-ok', bookTitle: 'Artemis' });
    const h = createHarness({
      wanted: [imported, eligible],
      recentlyImported: new Set(['book-imported']),
      searchResults: [release()],
    });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    // The release matches the imported book (The Martian) — the shield
    // keeps it out; only the other book is searched, and the release does
    // not match it, so nothing is grabbed.
    expect(h.searchRequests).toHaveLength(1);
    expect(h.searchRequests[0]!.query).toBe('Andy Weir Artemis');
    expect(summary.grabbed).toBe(0);
    expect(h.grabCalls).toHaveLength(0);
    expect(h.markSearchedCalls).toEqual([[eligible.bookId]]);
  });

  it('still reaches the rest of the queue behind a large shielded batch (#294)', async () => {
    // Shielded rows are never marked searched, so they stay at the front of
    // the queue: enough of them must not fill the whole fetch.
    const shielded = Array.from({ length: BOOK_WANTED_SEARCH_BUDGET * 4 }, (_, i) => `imported-${i}`);
    const h = createHarness({
      wanted: [...shielded, 'eligible'].map((id) => bookRow({ bookId: id })),
      recentlyImported: new Set(shielded),
    });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    expect(h.markSearchedCalls).toEqual([['eligible']]);
  });

  it('builds the "author title" query at mediaType books', async () => {
    const h = createHarness({
      wanted: [bookRow()],
      searchResults: [],
    });
    await runBookWantedSearch(h.deps, logger);
    expect(h.searchRequests).toEqual([
      { query: 'Andy Weir The Martian', mediaType: 'books', limit: 25 },
    ]);
  });
});

describe('runBookWantedSearch — author profile resolution', () => {
  it('reads the assigned author profile once', async () => {
    const h = createHarness({
      wanted: [bookRow()],
      searchResults: [],
    });
    await runBookWantedSearch(h.deps, logger);
    expect(h.profileGetCalls).toEqual([PROFILE_ID]);
  });

  it('caches the profile per author assignment across the sweep', async () => {
    const h = createHarness({
      wanted: [
        bookRow({ bookId: 'book-1' }),
        bookRow({ bookId: 'book-2' }),
        bookRow({ bookId: 'book-3', authorQualityProfileId: OTHER_PROFILE_ID }),
      ],
      searchResults: [],
    });
    await runBookWantedSearch(h.deps, logger);
    // Readarr assigns profiles per author (#45): two books of one author
    // share a single profile read; another author's assignment is its own.
    expect(h.profileGetCalls).toEqual([PROFILE_ID, OTHER_PROFILE_ID]);
  });

  it('reads the default directly for an author without an assigned profile', async () => {
    const h = createHarness({
      wanted: [bookRow({ authorQualityProfileId: null })],
      defaultProfile: profileRow({ id: DEFAULT_PROFILE_ID }),
      searchResults: [],
    });
    await runBookWantedSearch(h.deps, logger);
    expect(h.profileGetCalls).toEqual([]);
  });

  it('falls back to the default when the assigned profile was deleted', async () => {
    const h = createHarness({
      wanted: [bookRow()],
      profile: null,
      defaultProfile: profileRow({ id: DEFAULT_PROFILE_ID }),
      searchResults: [release()],
    });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary.grabbed).toBe(1);
    expect(h.grabCalls).toHaveLength(1);
  });

  it('skips a book with no usable profile and never marks it searched', async () => {
    const h = createHarness({
      wanted: [bookRow({ authorQualityProfileId: null })],
      defaultProfile: null,
      searchResults: [release()],
    });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 1, searched: 0, grabbed: 0, skipped: 1 });
    expect(h.searchRequests).toHaveLength(0);
    // Skipped books stay unsearched so a later profile fix retries them —
    // no book id is stamped (the store no-ops on the empty list).
    expect(h.markSearchedCalls.flat()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ bookId: expect.any(String) }),
      expect.any(String),
    );
  });

  it('skips a book whose stored profile qualities are unparseable', async () => {
    const h = createHarness({
      wanted: [bookRow()],
      profile: profileRow({ qualities: 'corrupt' }),
      searchResults: [release()],
    });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ searched: 0, grabbed: 0, skipped: 1 });
    expect(h.grabCalls).toHaveLength(0);
  });
});

describe('runBookWantedSearch — release filtering', () => {
  it('grabs the best compliant release under the book scope', async () => {
    const book = bookRow({ bookId: BOOK_ID });
    const h = createHarness({ wanted: [book], searchResults: [release()] });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 1, searched: 1, grabbed: 1 });
    expect(h.grabCalls).toHaveLength(1);
    const { request, episodeIds } = h.grabCalls[0]!;
    expect(request).toMatchObject({
      title: TITLE_OK,
      downloadUrl: MAGNET,
      guid: 'guid-1',
      size: 1024,
      seeders: 5,
      category: 7020,
      bookId: BOOK_ID,
    });
    // The book scope rides the row itself — no episode mapping table.
    expect(episodeIds).toBeUndefined();
    expect(h.markSearchedCalls).toEqual([[BOOK_ID]]);
  });

  it('skips releases that are not grabbable links', async () => {
    const h = createHarness({
      wanted: [bookRow()],
      searchResults: [release({ downloadUrl: 'https://indexer.example/getnzb?id=1.nzb' })],
    });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ searched: 1, grabbed: 0 });
    expect(h.grabCalls).toHaveLength(0);
  });

  it('skips releases that don\'t name both the author and the book', async () => {
    // The other book by the same author: the book title is absent.
    const otherBook = createHarness({
      wanted: [bookRow()],
      searchResults: [release({ title: TITLE_OTHER_BOOK })],
    });
    expect((await runBookWantedSearch(otherBook.deps, logger)).grabbed).toBe(0);
    expect(otherBook.grabCalls).toHaveLength(0);

    // The book title without the author: a one-entity release never
    // auto-grabs (the never-guess posture).
    const bookOnly = createHarness({
      wanted: [bookRow()],
      searchResults: [release({ title: TITLE_BOOK_ONLY })],
    });
    expect((await runBookWantedSearch(bookOnly.deps, logger)).grabbed).toBe(0);
    expect(bookOnly.grabCalls).toHaveLength(0);
  });

  it('matches whole tokens only — "The Martians" is not "The Martian"', async () => {
    const h = createHarness({
      wanted: [bookRow()],
      searchResults: [release({ title: TITLE_SUBSTRING_TRAP })],
    });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ searched: 1, grabbed: 0 });
    expect(h.grabCalls).toHaveLength(0);
  });

  it('grabs a later edition despite the differing edition tokens — there is no year rule', async () => {
    // Editions, reissues and reprints of a tracked book are legitimate
    // grabs (#176 — a 10th-anniversary edition is not a "remake").
    const h = createHarness({
      wanted: [bookRow()],
      searchResults: [release({ title: TITLE_REISSUE })],
    });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary.grabbed).toBe(1);
    expect(h.grabCalls[0]!.request.title).toBe(TITLE_REISSUE);
  });

  it('skips releases outside the quality profile and ungraded releases', async () => {
    const wrongFormat = createHarness({
      wanted: [bookRow()],
      searchResults: [release({ title: TITLE_MOBI })],
    });
    await runBookWantedSearch(wrongFormat.deps, logger);
    expect(wrongFormat.grabCalls).toHaveLength(0);

    const ungraded = createHarness({
      wanted: [bookRow()],
      searchResults: [release({ title: TITLE_UNGRADED })],
    });
    await runBookWantedSearch(ungraded.deps, logger);
    expect(ungraded.grabCalls).toHaveLength(0);
  });

  it('passes the matched releases guids to the books-module dedupe lookup', async () => {
    const h = createHarness({
      wanted: [bookRow()],
      searchResults: [release({ guid: 'guid-a' }), release({ guid: 'guid-b', title: TITLE_OK_ALT })],
    });
    await runBookWantedSearch(h.deps, logger);
    expect(h.grabsByGuidsModules).toEqual(['books']);
    expect(h.grabsByGuidsGuids).toEqual([['guid-a', 'guid-b']]);
  });
});

describe('runBookWantedSearch — best-release selection', () => {
  it('prefers more seeders over a larger file', async () => {
    const low = release({ title: TITLE_OK, seeders: 3, size: 5000, guid: 'guid-low' });
    const high = release({ title: TITLE_OK_ALT, seeders: 9, size: 100, guid: 'guid-high' });
    const h = createHarness({ wanted: [bookRow()], searchResults: [low, high] });
    await runBookWantedSearch(h.deps, logger);
    expect(h.grabCalls[0]!.request.title).toBe(TITLE_OK_ALT);
  });

  it('breaks seeders ties with the larger file', async () => {
    const small = release({ title: TITLE_OK, seeders: 5, size: 100, guid: 'guid-small' });
    const large = release({ title: TITLE_OK_ALT, seeders: 5, size: 900, guid: 'guid-large' });
    const h = createHarness({ wanted: [bookRow()], searchResults: [small, large] });
    await runBookWantedSearch(h.deps, logger);
    expect(h.grabCalls[0]!.request.title).toBe(TITLE_OK_ALT);
  });

  it('breaks full ties deterministically by title order', async () => {
    // Equal seeders and size: the lexicographically smaller title wins, in
    // either feed order.
    const rsr = release({ title: TITLE_OK_ALT, seeders: 5, size: 100, guid: 'guid-rsr' });
    const plain = release({ title: TITLE_OK, seeders: 5, size: 100, guid: 'guid-plain' });
    const forward = createHarness({ wanted: [bookRow()], searchResults: [rsr, plain] });
    await runBookWantedSearch(forward.deps, logger);
    const backward = createHarness({ wanted: [bookRow()], searchResults: [plain, rsr] });
    await runBookWantedSearch(backward.deps, logger);
    // TITLE_OK ("...[EPUB]") < TITLE_OK_ALT ("...[EPUB] - RSR") lexicographically.
    expect(forward.grabCalls[0]!.request.title).toBe(TITLE_OK);
    expect(backward.grabCalls[0]!.request.title).toBe(TITLE_OK);
  });
});

describe('runBookWantedSearch — guid dedupe', () => {
  const existingGrab = (
    status: GrabVerdict['status'],
    ageMs: number,
    reason: string | null = null,
  ) => new Map([['guid-1', { status, reason, createdAt: new Date(Date.now() - ageMs) }]]);

  it('never re-grabs a sent or imported release', async () => {
    for (const status of ['sent', 'imported'] as const) {
      const h = createHarness({
        wanted: [bookRow()],
        searchResults: [release()],
        grabsByGuids: existingGrab(status, 0),
      });
      const summary = await runBookWantedSearch(h.deps, logger);
      expect(summary.grabbed, status).toBe(0);
      expect(h.grabCalls, status).toHaveLength(0);
    }
  });

  it('never re-grabs an expired release, however long ago it was grabbed (#281)', async () => {
    for (const reason of ['torrent_gone', 'stale']) {
      const blocked = createHarness({
        wanted: [bookRow()],
        searchResults: [release()],
        grabsByGuids: existingGrab('failed', BOOK_FAILED_GRAB_COOLDOWN_MS * 30, reason),
      });
      expect((await runBookWantedSearch(blocked.deps, logger)).grabbed, reason).toBe(0);
      expect(blocked.grabCalls, reason).toHaveLength(0);
    }
  });

  it('blocks a failed release only inside the cooldown', async () => {
    const blocked = createHarness({
      wanted: [bookRow()],
      searchResults: [release()],
      grabsByGuids: existingGrab('failed', 0),
    });
    expect((await runBookWantedSearch(blocked.deps, logger)).grabbed).toBe(0);
    expect(blocked.grabCalls).toHaveLength(0);

    const retried = createHarness({
      wanted: [bookRow()],
      searchResults: [release()],
      grabsByGuids: existingGrab('failed', BOOK_FAILED_GRAB_COOLDOWN_MS + 60_000),
    });
    expect((await runBookWantedSearch(retried.deps, logger)).grabbed).toBe(1);
    expect(retried.grabCalls).toHaveLength(1);
  });

  it('re-grabs a guid-less release the book state does not block', async () => {
    // No guid → no dedupe possible; the in-flight guard is the only one.
    const h = createHarness({
      wanted: [bookRow()],
      searchResults: [release({ guid: null })],
    });
    expect((await runBookWantedSearch(h.deps, logger)).grabbed).toBe(1);
    expect(h.grabCalls[0]!.request.guid).toBe(null);
  });
});

describe('runBookWantedSearch — error isolation', () => {
  it('counts a failed book without sinking the sweep', async () => {
    const failing = bookRow({ bookId: 'book-fail', authorName: 'Author One' });
    const succeeding = bookRow({ bookId: 'book-ok' });
    const h = createHarness({
      wanted: [failing, succeeding],
      // The first book's search throws; the second gets a compliant
      // release that is grabbed.
      searchResults: (query) => {
        if (query.startsWith('Author One')) {
          throw new Error('indexer down');
        }
        return [release()];
      },
    });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 2, searched: 1, grabbed: 1, errors: 1 });
    // The failed book is still marked searched so the cooldown applies.
    expect(h.markSearchedCalls).toEqual([[failing.bookId, succeeding.bookId]]);
  });

  it('counts a failed grab and still marks the book searched', async () => {
    const h = createHarness({
      wanted: [bookRow()],
      searchResults: [release()],
      grabError: new Error('client unreachable'),
    });
    const summary = await runBookWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 1, searched: 0, grabbed: 0, errors: 1 });
    expect(h.markSearchedCalls).toHaveLength(1);
    // The grab failure is logged with a static reason code, never the message.
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'internal_error' }),
      expect.any(String),
    );
  });
});