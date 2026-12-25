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
  runTvWantedSearch,
  TV_FAILED_GRAB_COOLDOWN_MS,
  TV_WANTED_SEARCH_BUDGET,
  type TvWantedSearchDeps,
} from './search.js';
import type { TvWantedEpisodeRow } from './store.js';

/**
 * The wanted-episode sweep (#29) against fakes — no Postgres, no indexers,
 * no download clients. The decision logic under test: the enabled-indexer
 * bail, the search budget, the in-flight
 * exclusion, profile resolution (assigned → default fallback, corruption
 * skip, per-series caching), the release filters (grabbable link, series +
 * episode match, quality-profile compliance, guid dedupe with the failed
 * cooldown), best-release selection, per-episode error isolation, and the
 * markSearched scope.
 *
 * Release titles carry a trailing codec/group token so the shared filename
 * parsers (#87/#98/#110) grade them: `normalize` strips everything after
 * the last dot, so a bare "...1080p.WEB-DL" would lose its source token.
 */

const SERIES_ID = '33333333-3333-4333-8333-333333333333';
const PROFILE_ID = '44444444-4444-4444-8444-444444444444';
const DEFAULT_PROFILE_ID = '55555555-5555-4555-8555-555555555555';
const CLIENT_ID = '66666666-6666-4666-8666-666666666666';

const MAGNET =
  'magnet:?xt=urn:btih:ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12&tr=http://tracker.example/announce';

/** 1080p/web — grades clean and satisfies the default profile below. */
const TITLE_1080P = 'Abbott.Elementary.S01E02.1080p.WEB-DL.x264';
/** A different release group; same parse, distinct title for tie-breaks. */
const TITLE_1080P_ALT = 'Abbott.Elementary.S01E02.1080p.WEB-DL.EVO';
/** 480p/dvd — parses but fails a 1080p/web-only profile. */
const TITLE_480P = 'Abbott.Elementary.S01E02.480p.DVD.x264';
/** Wrong episode (3, not 2). */
const TITLE_EP3 = 'Abbott.Elementary.S01E03.1080p.WEB-DL.x264';
/** Wrong series. */
const TITLE_OTHER_SERIES = 'Other.Show.S01E02.1080p.WEB-DL.x264';
/** No gradeable quality token — the sweep never guesses (#110 posture). */
const TITLE_UNGRADED = 'Abbott.Elementary.S01E02.x264';

function episodeRow(overrides: Partial<TvWantedEpisodeRow> = {}): TvWantedEpisodeRow {
  return {
    episodeId: randomUUID(),
    episodeNumber: '2',
    seasonNumber: 1,
    seriesId: SERIES_ID,
    seriesTitle: 'Abbott Elementary',
    qualityProfileId: PROFILE_ID,
    lastWantedSearchAt: null,
    ...overrides,
  };
}

function release(overrides: Partial<IndexerRelease> = {}): IndexerRelease {
  return {
    title: TITLE_1080P,
    size: 1024,
    seeders: 5,
    leechers: 0,
    downloadUrl: MAGNET,
    guid: 'guid-1',
    category: 5040,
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
    categories: [5040],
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
    module: 'tv',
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
    moduleId: 'tv',
    // The sweep only ever grabs TV requests; the union parameter exists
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
  wanted?: TvWantedEpisodeRow[];
  /** File-less episodes beyond the wanted fetch (cooldown, budget); defaults to `wanted`. */
  missing?: TvWantedEpisodeRow[];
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
  const searchQueries: string[] = [];
  const grabsByGuidsGuids: string[][] = [];
  const grabCalls: Array<{
    request: TvGrabRequest | MovieGrabRequest | MusicGrabRequest | BookGrabRequest;
    episodeIds?: string[];
  }> = [];
  const profileGetCalls: string[] = [];

  const deps: TvWantedSearchDeps = {
    wantedStore: {
      async listWanted(_now, _cooldownBefore, limit, excludeIds) {
        listWantedLimits.push(limit);
        // Like the store: excluded first, then limited.
        return (options.wanted ?? []).filter((row) => !excludeIds.has(row.episodeId)).slice(0, limit);
      },
      async missingEpisodeIds(seriesId, seasonNumber, episodeNumbers) {
        return (options.missing ?? options.wanted ?? [])
          .filter(
            (row) =>
              row.seriesId === seriesId &&
              row.seasonNumber === seasonNumber &&
              episodeNumbers.map(String).includes(row.episodeNumber),
          )
          .map((row) => row.episodeId);
      },
      async markSearched(episodeIds) {
        markSearchedCalls.push([...episodeIds]);
      },
    },
    grabStore: {
      async grabsByGuids(_moduleId, guids) {
        grabsByGuidsGuids.push([...guids]);
        return options.grabsByGuids ?? new Map();
      },
      async inFlightEpisodeIds() {
        return options.inFlight ?? new Set<string>();
      },
      async recentlyImportedEpisodeIds() {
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
        searchQueries.push(request.query);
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
    searchQueries,
    grabsByGuidsGuids,
    grabCalls,
    profileGetCalls,
  };
}

const logger = { warn: vi.fn() };

describe('runTvWantedSearch — gating and budget', () => {
  it('bails before querying when no indexer is enabled', async () => {
    const h = createHarness({
      indexers: [indexerRow({ enabled: false })],
      wanted: [episodeRow()],
    });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(summary).toEqual({ candidates: 0, searched: 0, grabbed: 0, skipped: 0, errors: 0 });
    // The bail happens before listWanted, so the backlog is untouched.
    expect(h.listWantedLimits).toHaveLength(0);
    expect(h.searchQueries).toHaveLength(0);
    expect(h.markSearchedCalls).toEqual([]);
  });

  it('asks the store for one budget of candidates', async () => {
    const wanted = Array.from({ length: TV_WANTED_SEARCH_BUDGET + 5 }, (_, index) =>
      episodeRow({ episodeId: `ep-${index}`, episodeNumber: String(index + 1) }),
    );
    const h = createHarness({ wanted, searchResults: [] });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(h.listWantedLimits).toEqual([TV_WANTED_SEARCH_BUDGET]);
    expect(summary.candidates).toBe(TV_WANTED_SEARCH_BUDGET);
    expect(h.searchQueries).toHaveLength(TV_WANTED_SEARCH_BUDGET);
  });

  it('excludes episodes with an in-flight grab', async () => {
    const inFlight = episodeRow({ episodeId: 'ep-inflight' });
    const eligible = episodeRow({ episodeId: 'ep-ok' });
    const h = createHarness({
      wanted: [inFlight, eligible],
      inFlight: new Set(['ep-inflight']),
      searchResults: [],
    });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    expect(h.markSearchedCalls).toEqual([['ep-ok']]);
  });

  it('reaches the queue behind a large in-flight batch (#389)', async () => {
    const waiting = Array.from({ length: 40 }, () => episodeRow());
    const eligible = episodeRow();
    const h = createHarness({
      wanted: [...waiting, eligible],
      inFlight: new Set(waiting.map((row) => row.episodeId)),
      searchResults: [],
    });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    expect(h.markSearchedCalls).toEqual([[eligible.episodeId]]);
  });

  it('does not re-grab an episode whose import lands between the two reads (#389)', async () => {
    const row = episodeRow();
    const h = createHarness({ wanted: [row], searchResults: [release()] });
    let imported = false;
    const readThenImport = (visible: boolean) => {
      imported = true;
      return new Set(visible ? [row.episodeId] : []);
    };
    h.deps.grabStore.inFlightEpisodeIds = async () => readThenImport(!imported);
    h.deps.grabStore.recentlyImportedEpisodeIds = async () => readThenImport(imported);
    expect(await runTvWantedSearch(h.deps, logger)).toMatchObject({ candidates: 0, grabbed: 0 });
  });

  it('does not re-grab an episode whose import landed recently — the #294 shield', async () => {
    // The #294 window: the import placed the files, the media server has
    // not scanned them yet, so the episode still looks missing once the
    // cooldown expires — the shield must keep the sweep off it.
    const imported = episodeRow({ episodeId: 'ep-imported', episodeNumber: '2' });
    const eligible = episodeRow({ episodeId: 'ep-ok', episodeNumber: '3' });
    const h = createHarness({
      wanted: [imported, eligible],
      recentlyImported: new Set(['ep-imported']),
      searchResults: [release()],
    });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    // The release matches the imported episode (S01E02) — the shield keeps
    // it out; only the other episode is searched, and nothing is grabbed.
    expect(h.searchQueries).toEqual(['Abbott Elementary S01E03']);
    expect(summary.grabbed).toBe(0);
    expect(h.grabCalls).toHaveLength(0);
    expect(h.markSearchedCalls).toEqual([[eligible.episodeId]]);
  });

  it('still reaches the rest of the queue behind a large shielded batch (#294)', async () => {
    // Shielded rows are never marked searched, so they stay at the front of
    // the queue: enough of them must not fill the whole fetch.
    const shielded = Array.from({ length: TV_WANTED_SEARCH_BUDGET * 4 }, (_, i) => `imported-${i}`);
    const h = createHarness({
      wanted: [...shielded, 'eligible'].map((id) => episodeRow({ episodeId: id, episodeNumber: '2' })),
      recentlyImported: new Set(shielded),
    });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    expect(h.markSearchedCalls).toEqual([['eligible']]);
  });

  it('builds the SxxExx query from the series title and numbering', async () => {
    const h = createHarness({
      wanted: [episodeRow({ episodeNumber: '2', seasonNumber: 1 })],
      searchResults: [],
    });
    await runTvWantedSearch(h.deps, logger);
    expect(h.searchQueries).toEqual(['Abbott Elementary S01E02']);
  });
});

describe('runTvWantedSearch — profile resolution', () => {
  it('uses the assigned profile and reads it once per series', async () => {
    const h = createHarness({
      wanted: [
        episodeRow({ episodeId: 'ep-1', episodeNumber: '2' }),
        episodeRow({ episodeId: 'ep-2', episodeNumber: '3' }),
      ],
      searchResults: [],
    });
    await runTvWantedSearch(h.deps, logger);
    // Both episodes share the series, so the profile is read a single time.
    expect(h.profileGetCalls).toEqual([PROFILE_ID]);
  });

  it('falls back to the default when the assigned profile was deleted', async () => {
    const h = createHarness({
      wanted: [episodeRow()],
      profile: null,
      defaultProfile: profileRow({ id: DEFAULT_PROFILE_ID }),
      searchResults: [release()],
    });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(summary.grabbed).toBe(1);
    expect(h.grabCalls).toHaveLength(1);
  });

  it('skips an episode with no usable profile and never marks it searched', async () => {
    const h = createHarness({
      wanted: [episodeRow({ qualityProfileId: null })],
      defaultProfile: null,
      searchResults: [release()],
    });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 1, searched: 0, grabbed: 0, skipped: 1 });
    expect(h.searchQueries).toHaveLength(0);
    // Skipped episodes stay unsearched so a later profile fix retries them —
    // no episode id is stamped (the store no-ops on the empty list).
    expect(h.markSearchedCalls.flat()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ seriesId: SERIES_ID }),
      expect.any(String),
    );
  });

  it('skips a series whose stored profile qualities are unparseable', async () => {
    const h = createHarness({
      wanted: [episodeRow()],
      profile: profileRow({ qualities: 'corrupt' }),
      searchResults: [release()],
    });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ searched: 0, grabbed: 0, skipped: 1 });
    expect(h.grabCalls).toHaveLength(0);
  });
});

describe('runTvWantedSearch — release filtering', () => {
  it('grabs the best compliant release and records the episode scope', async () => {
    const episode = episodeRow({ episodeId: 'ep-target' });
    const h = createHarness({ wanted: [episode], searchResults: [release()] });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 1, searched: 1, grabbed: 1 });
    expect(h.grabCalls).toHaveLength(1);
    const { request, episodeIds } = h.grabCalls[0]!;
    expect(request).toMatchObject({
      title: TITLE_1080P,
      downloadUrl: MAGNET,
      guid: 'guid-1',
      size: 1024,
      seeders: 5,
      category: 5040,
      seriesId: SERIES_ID,
    });
    // The sweep's episode scope is what marks the grab in-flight.
    expect(episodeIds).toEqual(['ep-target']);
    expect(h.markSearchedCalls).toEqual([['ep-target']]);
  });

  it('grabs a pack once and records every missing episode it covers', async () => {
    const episodes = Array.from({ length: 5 }, (_, index) =>
      episodeRow({ episodeId: `ep-${index + 1}`, episodeNumber: String(index + 1) }),
    );
    const outside = episodeRow({ episodeId: 'ep-9', episodeNumber: '9' });
    const h = createHarness({
      // Episode 5 is missing too, but this sweep does not search it.
      wanted: [...episodes.slice(0, 4), outside],
      missing: [...episodes, outside],
      // Two packs, no guid: nothing but the coverage stops a second grab.
      searchResults: [
        release({ title: 'Abbott.Elementary.S01E01-E05.1080p.WEB-DL.x264', guid: null, seeders: 9 }),
        release({ title: 'Abbott.Elementary.S01E01-E05.1080p.WEB-DL.EVO', guid: null }),
      ],
    });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(h.grabCalls).toHaveLength(1);
    expect(h.grabCalls[0]!.episodeIds).toEqual(['ep-1', 'ep-2', 'ep-3', 'ep-4', 'ep-5']);
    // The covered episodes are left alone; the one outside is still searched.
    expect(h.searchQueries).toEqual(['Abbott Elementary S01E01', 'Abbott Elementary S01E09']);
    expect(h.markSearchedCalls).toEqual([['ep-1', 'ep-9']]);
    expect(summary).toMatchObject({ candidates: 5, searched: 2, grabbed: 1, errors: 0 });
  });

  it('still searches the covered episodes when the pack grab fails', async () => {
    const h = createHarness({
      wanted: [
        episodeRow({ episodeId: 'ep-1', episodeNumber: '1' }),
        episodeRow({ episodeId: 'ep-2', episodeNumber: '2' }),
      ],
      searchResults: [release({ title: 'Abbott.Elementary.S01E01-E05.1080p.WEB-DL.x264' })],
      grabError: new Error('client down'),
    });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(h.searchQueries).toHaveLength(2);
    expect(summary).toMatchObject({ grabbed: 0, errors: 2 });
  });

  it('skips releases that are not grabbable links', async () => {
    const h = createHarness({
      wanted: [episodeRow()],
      searchResults: [release({ downloadUrl: 'https://indexer.example/getnzb?id=1.nzb' })],
    });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ searched: 1, grabbed: 0 });
    expect(h.grabCalls).toHaveLength(0);
  });

  it('skips releases for a different episode or series', async () => {
    const wrongEpisode = createHarness({ wanted: [episodeRow()], searchResults: [release({ title: TITLE_EP3 })] });
    await runTvWantedSearch(wrongEpisode.deps, logger);
    expect(wrongEpisode.grabCalls).toHaveLength(0);

    const wrongSeries = createHarness({ wanted: [episodeRow()], searchResults: [release({ title: TITLE_OTHER_SERIES })] });
    await runTvWantedSearch(wrongSeries.deps, logger);
    expect(wrongSeries.grabCalls).toHaveLength(0);
  });

  it('skips releases outside the quality profile and ungraded releases', async () => {
    const wrongQuality = createHarness({ wanted: [episodeRow()], searchResults: [release({ title: TITLE_480P })] });
    await runTvWantedSearch(wrongQuality.deps, logger);
    expect(wrongQuality.grabCalls).toHaveLength(0);

    const ungraded = createHarness({ wanted: [episodeRow()], searchResults: [release({ title: TITLE_UNGRADED })] });
    await runTvWantedSearch(ungraded.deps, logger);
    expect(ungraded.grabCalls).toHaveLength(0);
  });

  it('passes the matched releases guids to the dedupe lookup', async () => {
    const h = createHarness({
      wanted: [episodeRow()],
      searchResults: [release({ guid: 'guid-a' }), release({ guid: 'guid-b', title: TITLE_1080P_ALT })],
    });
    await runTvWantedSearch(h.deps, logger);
    expect(h.grabsByGuidsGuids).toEqual([['guid-a', 'guid-b']]);
  });
});

describe('runTvWantedSearch — best-release selection', () => {
  it('prefers more seeders over a larger file', async () => {
    const low = release({ title: TITLE_1080P, seeders: 3, size: 5000, guid: 'guid-low' });
    const high = release({ title: TITLE_1080P_ALT, seeders: 9, size: 100, guid: 'guid-high' });
    const h = createHarness({ wanted: [episodeRow()], searchResults: [low, high] });
    await runTvWantedSearch(h.deps, logger);
    expect(h.grabCalls[0]!.request.title).toBe(TITLE_1080P_ALT);
  });

  it('breaks seeders ties with the larger file', async () => {
    const small = release({ title: TITLE_1080P, seeders: 5, size: 100, guid: 'guid-small' });
    const large = release({ title: TITLE_1080P_ALT, seeders: 5, size: 900, guid: 'guid-large' });
    const h = createHarness({ wanted: [episodeRow()], searchResults: [small, large] });
    await runTvWantedSearch(h.deps, logger);
    expect(h.grabCalls[0]!.request.title).toBe(TITLE_1080P_ALT);
  });

  it('breaks full ties deterministically by title order', async () => {
    // Equal seeders and size: the lexicographically smaller title wins, in
    // either feed order.
    const evo = release({ title: TITLE_1080P_ALT, seeders: 5, size: 100, guid: 'guid-evo' });
    const nt = release({ title: TITLE_1080P, seeders: 5, size: 100, guid: 'guid-nt' });
    const forward = createHarness({ wanted: [episodeRow()], searchResults: [evo, nt] });
    await runTvWantedSearch(forward.deps, logger);
    const backward = createHarness({ wanted: [episodeRow()], searchResults: [nt, evo] });
    await runTvWantedSearch(backward.deps, logger);
    // TITLE_1080P_ALT ("...EVO") < TITLE_1080P ("...x264") lexicographically.
    expect(forward.grabCalls[0]!.request.title).toBe(TITLE_1080P_ALT);
    expect(backward.grabCalls[0]!.request.title).toBe(TITLE_1080P_ALT);
  });
});

describe('runTvWantedSearch — guid dedupe', () => {
  const existingGrab = (
    status: GrabVerdict['status'],
    ageMs: number,
    reason: string | null = null,
  ) => new Map([['guid-1', { status, reason, createdAt: new Date(Date.now() - ageMs) }]]);

  it('never re-grabs a sent or imported release', async () => {
    for (const status of ['sent', 'imported'] as const) {
      const h = createHarness({
        wanted: [episodeRow()],
        searchResults: [release()],
        grabsByGuids: existingGrab(status, 0),
      });
      const summary = await runTvWantedSearch(h.deps, logger);
      expect(summary.grabbed, status).toBe(0);
      expect(h.grabCalls, status).toHaveLength(0);
    }
  });

  it('never re-grabs an expired release, however long ago it was grabbed (#281)', async () => {
    for (const reason of ['torrent_gone', 'stale']) {
      const blocked = createHarness({
        wanted: [episodeRow()],
        searchResults: [release()],
        grabsByGuids: existingGrab('failed', TV_FAILED_GRAB_COOLDOWN_MS * 30, reason),
      });
      expect((await runTvWantedSearch(blocked.deps, logger)).grabbed, reason).toBe(0);
      expect(blocked.grabCalls, reason).toHaveLength(0);
    }
  });

  it('blocks a failed release only inside the cooldown', async () => {
    const blocked = createHarness({
      wanted: [episodeRow()],
      searchResults: [release()],
      grabsByGuids: existingGrab('failed', 0),
    });
    expect((await runTvWantedSearch(blocked.deps, logger)).grabbed).toBe(0);
    expect(blocked.grabCalls).toHaveLength(0);

    const retried = createHarness({
      wanted: [episodeRow()],
      searchResults: [release()],
      grabsByGuids: existingGrab('failed', TV_FAILED_GRAB_COOLDOWN_MS + 60_000),
    });
    expect((await runTvWantedSearch(retried.deps, logger)).grabbed).toBe(1);
    expect(retried.grabCalls).toHaveLength(1);
  });

  it('re-grabs a guid-less release the episode state does not block', async () => {
    // No guid → no dedupe possible; the in-flight guard is the only one.
    const h = createHarness({
      wanted: [episodeRow()],
      searchResults: [release({ guid: null })],
    });
    expect((await runTvWantedSearch(h.deps, logger)).grabbed).toBe(1);
    expect(h.grabCalls[0]!.request.guid).toBe(null);
  });
});

describe('runTvWantedSearch — error isolation', () => {
  it('counts a failed episode without sinking the sweep', async () => {
    const failing = episodeRow({ episodeId: 'ep-fail', episodeNumber: '2' });
    const succeeding = episodeRow({ episodeId: 'ep-ok', episodeNumber: '3' });
    const h = createHarness({
      wanted: [failing, succeeding],
      // The first episode's search throws; the second gets an episode-3
      // release that complies with the profile and is grabbed.
      searchResults: (query) => {
        if (query.includes('E02')) {
          throw new Error('indexer down');
        }
        return [release({ title: TITLE_EP3, guid: 'guid-ep3' })];
      },
    });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 2, searched: 1, grabbed: 1, errors: 1 });
    // The failed episode is still marked searched so the cooldown applies.
    expect(h.markSearchedCalls).toEqual([[failing.episodeId, succeeding.episodeId]]);
  });

  it('counts a failed grab and still marks the episode searched', async () => {
    const h = createHarness({
      wanted: [episodeRow()],
      searchResults: [release()],
      grabError: new Error('client unreachable'),
    });
    const summary = await runTvWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 1, searched: 0, grabbed: 0, errors: 1 });
    expect(h.markSearchedCalls).toHaveLength(1);
    // The grab failure is logged with a static reason code, never the message.
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'internal_error' }),
      expect.any(String),
    );
  });
});