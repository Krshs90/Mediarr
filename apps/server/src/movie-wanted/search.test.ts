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
  MOVIE_FAILED_GRAB_COOLDOWN_MS,
  MOVIE_WANTED_SEARCH_COOLDOWN_MS,
  MOVIE_WANTED_SEARCH_BUDGET,
  runMovieWantedSearch,
  type MovieWantedSearchDeps,
} from './search.js';
import type { MovieWantedRow } from './store.js';

/**
 * The wanted-movie sweep (#145) against fakes — no Postgres, no indexers,
 * no download clients. The movie-side mirror of the wanted-episode suite:
 * the enabled-indexer bail, the search budget, the in-flight
 * filter, profile resolution (assigned → default fallback, corruption
 * skip, per-movie caching), the release filters (grabbable link, movie
 * title match, the remake-blocking year rule, quality-profile compliance,
 * guid dedupe with the failed cooldown), best-release selection, per-movie
 * error isolation, and the markSearched scope.
 *
 * The release titles carry year tokens so parseMovieTitle's year cut
 * (#144) removes the quality/group tail — the same shape the movie
 * import's attribution sees.
 */

const MOVIE_ID = '33333333-3333-4333-8333-333333333333';
const PROFILE_ID = '44444444-4444-4444-8444-444444444444';
const DEFAULT_PROFILE_ID = '55555555-5555-4555-8555-555555555555';
const CLIENT_ID = '66666666-6666-4666-8666-666666666666';

const MAGNET =
  'magnet:?xt=urn:btih:ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12&tr=http://tracker.example/announce';

/** 1080p/web — grades clean and satisfies the default profile below. */
const TITLE_OK = "Ocean's.Eleven.2001.1080p.WEB-DL.x264";
/** A different release group; same parse, distinct title for tie-breaks. */
const TITLE_OK_ALT = "Ocean's.Eleven.2001.1080p.WEB-DL.EVO";
/** 480p/dvd — parses but fails a 1080p/web-only profile. */
const TITLE_480P = "Ocean's.Eleven.2001.480p.DVD.x264";
/** The 1960 remake — the year rule blocks it (#145). */
const TITLE_REMAKE = "Ocean's.Eleven.1960.1080p.WEB-DL.x264";
/** Year-less: matches on title alone (the documented trade-off). Space-separated
 * because the dot before "WEB-DL" would parse as an extension boundary. */
const TITLE_NO_YEAR = 'Ocean\'s Eleven 1080p WEB-DL';
/** A different movie entirely. */
const TITLE_OTHER_MOVIE = "Ocean's.Thirteen.2007.1080p.WEB-DL.x264";
/** No gradeable quality token — the sweep never guesses (#110 posture). */
const TITLE_UNGRADED = "Ocean's.Eleven.2001.x264";

function movieRow(overrides: Partial<MovieWantedRow> = {}): MovieWantedRow {
  return {
    movieId: randomUUID(),
    title: "Ocean's Eleven",
    year: 2001,
    qualityProfileId: PROFILE_ID,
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
    category: 2070,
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
    categories: [2070],
    enabled: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    health: null,
    ...overrides,
  };
}

/** The default assigned profile: 1080p/web only. */
function profileRow(overrides: Partial<QualityProfileRow> = {}): QualityProfileRow {
  return {
    id: PROFILE_ID,
    module: 'movies',
    name: 'HD-1080p',
    isDefault: false,
    qualities: [{ resolution: '1080p', source: 'web' }],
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
    moduleId: 'movies',
    // The sweep only ever grabs movie requests; the union parameter exists
    // because the fake implements the parameterized grab service (#145).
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
  wanted?: MovieWantedRow[];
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

  const deps: MovieWantedSearchDeps = {
    wantedStore: {
      async listWanted(_cooldownBefore, limit, excludeIds) {
        listWantedLimits.push(limit);
        // Like the store: excluded first, then limited.
        return (options.wanted ?? []).filter((row) => !excludeIds.has(row.movieId)).slice(0, limit);
      },
      async markSearched(movieIds) {
        markSearchedCalls.push([...movieIds]);
      },
    },
    grabStore: {
      async grabsByGuids(moduleId, guids) {
        grabsByGuidsModules.push(moduleId);
        grabsByGuidsGuids.push([...guids]);
        return options.grabsByGuids ?? new Map();
      },
      async inFlightMovieIds() {
        return options.inFlight ?? new Set<string>();
      },
      async recentlyImportedMovieIds() {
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

describe('runMovieWantedSearch — gating and budget', () => {
  it('bails before querying when no indexer is enabled', async () => {
    const h = createHarness({
      indexers: [indexerRow({ enabled: false })],
      wanted: [movieRow()],
    });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(summary).toEqual({ candidates: 0, searched: 0, grabbed: 0, skipped: 0, errors: 0 });
    // The bail happens before listWanted, so the backlog is untouched.
    expect(h.listWantedLimits).toHaveLength(0);
    expect(h.searchRequests).toHaveLength(0);
    expect(h.markSearchedCalls).toEqual([]);
  });

  it('asks the store for one budget of candidates', async () => {
    const wanted = Array.from({ length: MOVIE_WANTED_SEARCH_BUDGET + 5 }, (_, index) =>
      movieRow({ movieId: `movie-${index}` }),
    );
    const h = createHarness({ wanted, searchResults: [] });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(h.listWantedLimits).toEqual([MOVIE_WANTED_SEARCH_BUDGET]);
    expect(summary.candidates).toBe(MOVIE_WANTED_SEARCH_BUDGET);
    expect(h.searchRequests).toHaveLength(MOVIE_WANTED_SEARCH_BUDGET);
  });

  it('excludes movies with an in-flight grab', async () => {
    const inFlight = movieRow({ movieId: 'movie-inflight' });
    const eligible = movieRow({ movieId: 'movie-ok' });
    const h = createHarness({
      wanted: [inFlight, eligible],
      inFlight: new Set(['movie-inflight']),
      searchResults: [],
    });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    expect(h.searchRequests[0]!.query).toBe("Ocean's Eleven (2001)");
  });

  it('reaches the queue behind a large in-flight batch (#389)', async () => {
    const waiting = Array.from({ length: 40 }, () => movieRow());
    const eligible = movieRow();
    const h = createHarness({
      wanted: [...waiting, eligible],
      inFlight: new Set(waiting.map((row) => row.movieId)),
      searchResults: [],
    });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    expect(h.markSearchedCalls).toEqual([[eligible.movieId]]);
  });

  it('does not re-grab a movie whose import lands between the two reads (#389)', async () => {
    const row = movieRow();
    const h = createHarness({ wanted: [row], searchResults: [release()] });
    let imported = false;
    const readThenImport = (visible: boolean) => {
      imported = true;
      return new Set(visible ? [row.movieId] : []);
    };
    h.deps.grabStore.inFlightMovieIds = async () => readThenImport(!imported);
    h.deps.grabStore.recentlyImportedMovieIds = async () => readThenImport(imported);
    expect(await runMovieWantedSearch(h.deps, logger)).toMatchObject({ candidates: 0, grabbed: 0 });
  });

  it('does not re-grab a movie whose import landed recently — the #294 shield', async () => {
    // The #294 window: the import placed the files, the media server has
    // not scanned them yet, so the movie still looks missing once the
    // cooldown expires — the shield must keep the sweep off it.
    const imported = movieRow({ movieId: 'movie-imported' });
    const eligible = movieRow({
      movieId: 'movie-ok',
      title: 'Synecdoche, New York',
      year: 2008,
    });
    const h = createHarness({
      wanted: [imported, eligible],
      recentlyImported: new Set(['movie-imported']),
      searchResults: [release()],
    });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    // The release matches the imported movie (Ocean's Eleven 2001) — the
    // shield keeps it out; only the other movie is searched, and the
    // release does not match it, so nothing is grabbed.
    expect(h.searchRequests).toHaveLength(1);
    expect(h.searchRequests[0]!.query).toBe('Synecdoche, New York (2008)');
    expect(summary.grabbed).toBe(0);
    expect(h.grabCalls).toHaveLength(0);
    expect(h.markSearchedCalls).toEqual([[eligible.movieId]]);
  });

  it('still reaches the rest of the queue behind a large shielded batch (#294)', async () => {
    // Shielded rows are never marked searched, so they stay at the front of
    // the queue: enough of them must not fill the whole fetch.
    const shielded = Array.from({ length: MOVIE_WANTED_SEARCH_BUDGET * 4 }, (_, i) => `imported-${i}`);
    const h = createHarness({
      wanted: [...shielded, 'eligible'].map((id) => movieRow({ movieId: id })),
      recentlyImported: new Set(shielded),
    });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    expect(h.markSearchedCalls).toEqual([['eligible']]);
  });

  it('builds the "Title (Year)" query at mediaType movies', async () => {
    const h = createHarness({
      wanted: [movieRow()],
      searchResults: [],
    });
    await runMovieWantedSearch(h.deps, logger);
    expect(h.searchRequests).toEqual([
      { query: "Ocean's Eleven (2001)", mediaType: 'movies', limit: 25 },
    ]);
  });

  it('omits the year from the query when the movie has none', async () => {
    const h = createHarness({
      wanted: [movieRow({ year: null })],
      searchResults: [],
    });
    await runMovieWantedSearch(h.deps, logger);
    expect(h.searchRequests[0]!.query).toBe("Ocean's Eleven");
  });
});

describe('runMovieWantedSearch — profile resolution', () => {
  it('reads the assigned profile once per movie', async () => {
    const h = createHarness({
      wanted: [movieRow({ movieId: 'movie-1' }), movieRow({ movieId: 'movie-2' })],
      searchResults: [],
    });
    await runMovieWantedSearch(h.deps, logger);
    // The cache is per-movie (each movie's assignment is its own read).
    expect(h.profileGetCalls).toEqual([PROFILE_ID, PROFILE_ID]);
  });

  it('reads the default directly for a movie without an assigned profile', async () => {
    const h = createHarness({
      wanted: [movieRow({ qualityProfileId: null })],
      defaultProfile: profileRow({ id: DEFAULT_PROFILE_ID }),
      searchResults: [],
    });
    await runMovieWantedSearch(h.deps, logger);
    expect(h.profileGetCalls).toEqual([]);
  });

  it('falls back to the default when the assigned profile was deleted', async () => {
    const h = createHarness({
      wanted: [movieRow()],
      profile: null,
      defaultProfile: profileRow({ id: DEFAULT_PROFILE_ID }),
      searchResults: [release()],
    });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(summary.grabbed).toBe(1);
    expect(h.grabCalls).toHaveLength(1);
  });

  it('skips a movie with no usable profile and never marks it searched', async () => {
    const h = createHarness({
      wanted: [movieRow({ qualityProfileId: null })],
      defaultProfile: null,
      searchResults: [release()],
    });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 1, searched: 0, grabbed: 0, skipped: 1 });
    expect(h.searchRequests).toHaveLength(0);
    // Skipped movies stay unsearched so a later profile fix retries them —
    // no movie id is stamped (the store no-ops on the empty list).
    expect(h.markSearchedCalls.flat()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ movieId: expect.any(String) }),
      expect.any(String),
    );
  });

  it('skips a movie whose stored profile qualities are unparseable', async () => {
    const h = createHarness({
      wanted: [movieRow()],
      profile: profileRow({ qualities: 'corrupt' }),
      searchResults: [release()],
    });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ searched: 0, grabbed: 0, skipped: 1 });
    expect(h.grabCalls).toHaveLength(0);
  });
});

describe('runMovieWantedSearch — release filtering', () => {
  it('grabs the best compliant release under the movie scope', async () => {
    const movie = movieRow({ movieId: MOVIE_ID });
    const h = createHarness({ wanted: [movie], searchResults: [release()] });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 1, searched: 1, grabbed: 1 });
    expect(h.grabCalls).toHaveLength(1);
    const { request, episodeIds } = h.grabCalls[0]!;
    expect(request).toMatchObject({
      title: TITLE_OK,
      downloadUrl: MAGNET,
      guid: 'guid-1',
      size: 1024,
      seeders: 5,
      category: 2070,
      movieId: MOVIE_ID,
    });
    // The movie scope rides the row itself — no episode mapping table.
    expect(episodeIds).toBeUndefined();
    expect(h.markSearchedCalls).toEqual([[MOVIE_ID]]);
  });

  it('skips releases that are not grabbable links', async () => {
    const h = createHarness({
      wanted: [movieRow()],
      searchResults: [release({ downloadUrl: 'https://indexer.example/getnzb?id=1.nzb' })],
    });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ searched: 1, grabbed: 0 });
    expect(h.grabCalls).toHaveLength(0);
  });

  it('skips releases for a different movie', async () => {
    const h = createHarness({
      wanted: [movieRow()],
      searchResults: [release({ title: TITLE_OTHER_MOVIE })],
    });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ searched: 1, grabbed: 0 });
    expect(h.grabCalls).toHaveLength(0);
  });

  it('blocks a remake by the year rule and accepts year-less matches', async () => {
    // The 1960 remake parses the same title but a different year — the
    // rule blocks it (the documented remake trade-off).
    const remake = createHarness({
      wanted: [movieRow()],
      searchResults: [release({ title: TITLE_REMAKE })],
    });
    expect((await runMovieWantedSearch(remake.deps, logger)).grabbed).toBe(0);
    expect(remake.grabCalls).toHaveLength(0);

    // A year-less scene release matches on title alone: requiring a year
    // token would make most real releases ungrabable.
    const yearless = createHarness({
      wanted: [movieRow()],
      searchResults: [release({ title: TITLE_NO_YEAR })],
    });
    expect((await runMovieWantedSearch(yearless.deps, logger)).grabbed).toBe(1);
    expect(yearless.grabCalls).toHaveLength(1);
  });

  it('skips releases outside the quality profile and ungraded releases', async () => {
    const wrongQuality = createHarness({
      wanted: [movieRow()],
      searchResults: [release({ title: TITLE_480P })],
    });
    await runMovieWantedSearch(wrongQuality.deps, logger);
    expect(wrongQuality.grabCalls).toHaveLength(0);

    const ungraded = createHarness({
      wanted: [movieRow()],
      searchResults: [release({ title: TITLE_UNGRADED })],
    });
    await runMovieWantedSearch(ungraded.deps, logger);
    expect(ungraded.grabCalls).toHaveLength(0);
  });

  it('passes the matched releases guids to the movies-module dedupe lookup', async () => {
    const h = createHarness({
      wanted: [movieRow()],
      searchResults: [release({ guid: 'guid-a' }), release({ guid: 'guid-b', title: TITLE_OK_ALT })],
    });
    await runMovieWantedSearch(h.deps, logger);
    expect(h.grabsByGuidsModules).toEqual(['movies']);
    expect(h.grabsByGuidsGuids).toEqual([['guid-a', 'guid-b']]);
  });
});

describe('runMovieWantedSearch — best-release selection', () => {
  it('prefers more seeders over a larger file', async () => {
    const low = release({ title: TITLE_OK, seeders: 3, size: 5000, guid: 'guid-low' });
    const high = release({ title: TITLE_OK_ALT, seeders: 9, size: 100, guid: 'guid-high' });
    const h = createHarness({ wanted: [movieRow()], searchResults: [low, high] });
    await runMovieWantedSearch(h.deps, logger);
    expect(h.grabCalls[0]!.request.title).toBe(TITLE_OK_ALT);
  });

  it('breaks seeders ties with the larger file', async () => {
    const small = release({ title: TITLE_OK, seeders: 5, size: 100, guid: 'guid-small' });
    const large = release({ title: TITLE_OK_ALT, seeders: 5, size: 900, guid: 'guid-large' });
    const h = createHarness({ wanted: [movieRow()], searchResults: [small, large] });
    await runMovieWantedSearch(h.deps, logger);
    expect(h.grabCalls[0]!.request.title).toBe(TITLE_OK_ALT);
  });

  it('breaks full ties deterministically by title order', async () => {
    // Equal seeders and size: the lexicographically smaller title wins, in
    // either feed order.
    const evo = release({ title: TITLE_OK_ALT, seeders: 5, size: 100, guid: 'guid-evo' });
    const x264 = release({ title: TITLE_OK, seeders: 5, size: 100, guid: 'guid-x264' });
    const forward = createHarness({ wanted: [movieRow()], searchResults: [evo, x264] });
    await runMovieWantedSearch(forward.deps, logger);
    const backward = createHarness({ wanted: [movieRow()], searchResults: [x264, evo] });
    await runMovieWantedSearch(backward.deps, logger);
    // TITLE_OK_ALT ("...EVO") < TITLE_OK ("...x264") lexicographically.
    expect(forward.grabCalls[0]!.request.title).toBe(TITLE_OK_ALT);
    expect(backward.grabCalls[0]!.request.title).toBe(TITLE_OK_ALT);
  });
});

describe('runMovieWantedSearch — guid dedupe', () => {
  const existingGrab = (
    status: GrabVerdict['status'],
    ageMs: number,
    reason: string | null = null,
  ) => new Map([['guid-1', { status, reason, createdAt: new Date(Date.now() - ageMs) }]]);

  it('never re-grabs a sent or imported release', async () => {
    for (const status of ['sent', 'imported'] as const) {
      const h = createHarness({
        wanted: [movieRow()],
        searchResults: [release()],
        grabsByGuids: existingGrab(status, 0),
      });
      const summary = await runMovieWantedSearch(h.deps, logger);
      expect(summary.grabbed, status).toBe(0);
      expect(h.grabCalls, status).toHaveLength(0);
    }
  });

  it('never re-grabs an expired release, however long ago it was grabbed (#281)', async () => {
    for (const reason of ['torrent_gone', 'stale']) {
      const blocked = createHarness({
        wanted: [movieRow()],
        searchResults: [release()],
        grabsByGuids: existingGrab('failed', MOVIE_FAILED_GRAB_COOLDOWN_MS * 30, reason),
      });
      expect((await runMovieWantedSearch(blocked.deps, logger)).grabbed, reason).toBe(0);
      expect(blocked.grabCalls, reason).toHaveLength(0);
    }
  });

  it('blocks a failed release only inside the cooldown', async () => {
    const blocked = createHarness({
      wanted: [movieRow()],
      searchResults: [release()],
      grabsByGuids: existingGrab('failed', 0),
    });
    expect((await runMovieWantedSearch(blocked.deps, logger)).grabbed).toBe(0);
    expect(blocked.grabCalls).toHaveLength(0);

    const retried = createHarness({
      wanted: [movieRow()],
      searchResults: [release()],
      grabsByGuids: existingGrab('failed', MOVIE_FAILED_GRAB_COOLDOWN_MS + 60_000),
    });
    expect((await runMovieWantedSearch(retried.deps, logger)).grabbed).toBe(1);
    expect(retried.grabCalls).toHaveLength(1);
  });

  it('moves on to the next release after the client refused the best one (#284)', async () => {
    const h = createHarness({
      wanted: [movieRow()],
      searchResults: [
        release({ seeders: 50 }),
        release({ seeders: 5, guid: 'guid-2' }),
      ],
      // The verdict the grab service records, one search cooldown later.
      grabsByGuids: existingGrab('failed', MOVIE_WANTED_SEARCH_COOLDOWN_MS, 'add_rejected'),
    });
    expect((await runMovieWantedSearch(h.deps, logger)).grabbed).toBe(1);
    expect(h.grabCalls.map((call) => call.request.guid)).toEqual(['guid-2']);
  });

  it('re-grabs a guid-less release the movie state does not block', async () => {
    // No guid → no dedupe possible; the in-flight guard is the only one.
    const h = createHarness({
      wanted: [movieRow()],
      searchResults: [release({ guid: null })],
    });
    expect((await runMovieWantedSearch(h.deps, logger)).grabbed).toBe(1);
    expect(h.grabCalls[0]!.request.guid).toBe(null);
  });
});

describe('runMovieWantedSearch — error isolation', () => {
  it('counts a failed movie without sinking the sweep', async () => {
    const failing = movieRow({ movieId: 'movie-fail', title: 'Movie One' });
    const succeeding = movieRow({ movieId: 'movie-ok' });
    const h = createHarness({
      wanted: [failing, succeeding],
      // The first movie's search throws; the second gets a compliant
      // release that is grabbed.
      searchResults: (query) => {
        if (query.startsWith('Movie One')) {
          throw new Error('indexer down');
        }
        return [release()];
      },
    });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 2, searched: 1, grabbed: 1, errors: 1 });
    // The failed movie is still marked searched so the cooldown applies.
    expect(h.markSearchedCalls).toEqual([[failing.movieId, succeeding.movieId]]);
  });

  it('counts a failed grab and still marks the movie searched', async () => {
    const h = createHarness({
      wanted: [movieRow()],
      searchResults: [release()],
      grabError: new Error('client unreachable'),
    });
    const summary = await runMovieWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 1, searched: 0, grabbed: 0, errors: 1 });
    expect(h.markSearchedCalls).toHaveLength(1);
    // The grab failure is logged with a static reason code, never the message.
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'internal_error' }),
      expect.any(String),
    );
  });
});