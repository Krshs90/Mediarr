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
  MUSIC_FAILED_GRAB_COOLDOWN_MS,
  MUSIC_WANTED_SEARCH_BUDGET,
  runMusicWantedSearch,
  type MusicWantedSearchDeps,
} from './search.js';
import type { MusicWantedRow } from './store.js';

/**
 * The wanted-album sweep (#161) against fakes — no Postgres, no indexers,
 * no download clients. The music-side mirror of the wanted-movie suite:
 * the enabled-indexer bail, the search budget, the in-flight
 * filter, artist-level profile resolution (assigned → default fallback,
 * corruption skip, per-artist caching), the release filters (grabbable
 * link, the two-entity name check, the quality-profile compliance, guid
 * dedupe with the failed cooldown), best-release selection, per-album
 * error isolation, and the markSearched scope.
 *
 * Music-specific postures the movie suite doesn't carry: the two-entity
 * match (a release must name BOTH artist and album as whole tokens — no
 * boundary parsing), the absent year rule (reissues and editions are
 * legitimate grabs), and the per-artist profile cache (Lidarr assigns
 * profiles per artist, so a backlog of one artist's albums reads the
 * profile once).
 */

const ALBUM_ID = '33333333-3333-4333-8333-333333333333';
const PROFILE_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_PROFILE_ID = '44444444-4444-4444-8444-444444444445';
const DEFAULT_PROFILE_ID = '55555555-5555-4555-8555-555555555555';
const CLIENT_ID = '66666666-6666-4666-8666-666666666666';

const MAGNET =
  'magnet:?xt=urn:btih:ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12&tr=http://tracker.example/announce';

/** FLAC — grades clean and satisfies the default profile below. */
const TITLE_OK = 'Radiohead - Ok Computer (1997) [FLAC]';
/** A second release group; same parse, distinct title for tie-breaks. */
const TITLE_OK_ALT = 'Radiohead - Ok Computer (1997) [FLAC] - RSR';
/** MP3 — parses but fails a FLAC-only profile. */
const TITLE_MP3 = 'Radiohead - Ok Computer (1997) [MP3]';
/** A different album by the same artist — the album name is absent. */
const TITLE_OTHER_ALBUM = 'Radiohead - Pablo Honey (1993) [FLAC]';
/** The album name only — the artist is absent (a one-entity release). */
const TITLE_ALBUM_ONLY = 'Ok Computer (1997) [FLAC]';
/** The substring trap: "ok computerize" must not match "Ok Computer". */
const TITLE_SUBSTRING_TRAP = 'Radiohead - Ok Computerize (1997) [FLAC]';
/** A reissue edition — the differing year token is no obstacle (#161). */
const TITLE_REISSUE = 'Radiohead - Ok Computer 2021 Remaster [FLAC]';
/** No format token — the sweep never guesses (#41's posture). */
const TITLE_UNGRADED = 'Radiohead - Ok Computer (1997)';

function albumRow(overrides: Partial<MusicWantedRow> = {}): MusicWantedRow {
  return {
    albumId: randomUUID(),
    albumTitle: 'Ok Computer',
    artistName: 'Radiohead',
    artistQualityProfileId: PROFILE_ID,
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
    category: 3010,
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
    categories: [3010],
    enabled: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    health: null,
    ...overrides,
  };
}

/** The default assigned profile: FLAC only. */
function profileRow(overrides: Partial<QualityProfileRow> = {}): QualityProfileRow {
  return {
    id: PROFILE_ID,
    module: 'music',
    name: 'Lossless',
    isDefault: false,
    qualities: [{ format: 'flac' }],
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
    moduleId: 'music',
    // The sweep only ever grabs music requests; the union parameter exists
    // because the fake implements the parameterized grab service (#161).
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
  wanted?: MusicWantedRow[];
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

  const deps: MusicWantedSearchDeps = {
    wantedStore: {
      async listWanted(_cooldownBefore, limit, excludeIds) {
        listWantedLimits.push(limit);
        // Like the store: excluded first, then limited.
        return (options.wanted ?? []).filter((row) => !excludeIds.has(row.albumId)).slice(0, limit);
      },
      async markSearched(albumIds) {
        markSearchedCalls.push([...albumIds]);
      },
    },
    grabStore: {
      async grabsByGuids(moduleId, guids) {
        grabsByGuidsModules.push(moduleId);
        grabsByGuidsGuids.push([...guids]);
        return options.grabsByGuids ?? new Map();
      },
      async inFlightAlbumIds() {
        return options.inFlight ?? new Set<string>();
      },
      async recentlyImportedAlbumIds() {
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

describe('runMusicWantedSearch — gating and budget', () => {
  it('bails before querying when no indexer is enabled', async () => {
    const h = createHarness({
      indexers: [indexerRow({ enabled: false })],
      wanted: [albumRow()],
    });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary).toEqual({ candidates: 0, searched: 0, grabbed: 0, skipped: 0, errors: 0 });
    // The bail happens before listWanted, so the backlog is untouched.
    expect(h.listWantedLimits).toHaveLength(0);
    expect(h.searchRequests).toHaveLength(0);
    expect(h.markSearchedCalls).toEqual([]);
  });

  it('asks the store for one budget of candidates', async () => {
    const wanted = Array.from({ length: MUSIC_WANTED_SEARCH_BUDGET + 5 }, (_, index) =>
      albumRow({ albumId: `album-${index}` }),
    );
    const h = createHarness({ wanted, searchResults: [] });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(h.listWantedLimits).toEqual([MUSIC_WANTED_SEARCH_BUDGET]);
    expect(summary.candidates).toBe(MUSIC_WANTED_SEARCH_BUDGET);
    expect(h.searchRequests).toHaveLength(MUSIC_WANTED_SEARCH_BUDGET);
  });

  it('excludes albums with an in-flight grab', async () => {
    const inFlight = albumRow({ albumId: 'album-inflight' });
    const eligible = albumRow({ albumId: 'album-ok' });
    const h = createHarness({
      wanted: [inFlight, eligible],
      inFlight: new Set(['album-inflight']),
      searchResults: [],
    });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    expect(h.searchRequests[0]!.query).toBe('Radiohead Ok Computer');
  });

  it('reaches the queue behind a large in-flight batch (#389)', async () => {
    const waiting = Array.from({ length: 40 }, () => albumRow());
    const eligible = albumRow();
    const h = createHarness({
      wanted: [...waiting, eligible],
      inFlight: new Set(waiting.map((row) => row.albumId)),
      searchResults: [],
    });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    expect(h.markSearchedCalls).toEqual([[eligible.albumId]]);
  });

  it('does not re-grab an album whose import lands between the two reads (#389)', async () => {
    const row = albumRow();
    const h = createHarness({ wanted: [row], searchResults: [release()] });
    let imported = false;
    const readThenImport = (visible: boolean) => {
      imported = true;
      return new Set(visible ? [row.albumId] : []);
    };
    h.deps.grabStore.inFlightAlbumIds = async () => readThenImport(!imported);
    h.deps.grabStore.recentlyImportedAlbumIds = async () => readThenImport(imported);
    expect(await runMusicWantedSearch(h.deps, logger)).toMatchObject({ candidates: 0, grabbed: 0 });
  });

  it('does not re-grab an album whose import landed recently — the #294 shield', async () => {
    // The #294 window: the import placed the files, the media server has
    // not scanned them yet, so the album still looks missing once the
    // cooldown expires — the shield must keep the sweep off it.
    const imported = albumRow({ albumId: 'album-imported' });
    const eligible = albumRow({ albumId: 'album-ok', albumTitle: 'Pablo Honey' });
    const h = createHarness({
      wanted: [imported, eligible],
      recentlyImported: new Set(['album-imported']),
      searchResults: [release()],
    });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    // The release matches the imported album (Ok Computer) — the shield
    // keeps it out; only the other album is searched, and the release does
    // not match it, so nothing is grabbed.
    expect(h.searchRequests).toHaveLength(1);
    expect(h.searchRequests[0]!.query).toBe('Radiohead Pablo Honey');
    expect(summary.grabbed).toBe(0);
    expect(h.grabCalls).toHaveLength(0);
    expect(h.markSearchedCalls).toEqual([[eligible.albumId]]);
  });

  it('still reaches the rest of the queue behind a large shielded batch (#294)', async () => {
    // Shielded rows are never marked searched, so they stay at the front of
    // the queue: enough of them must not fill the whole fetch.
    const shielded = Array.from({ length: MUSIC_WANTED_SEARCH_BUDGET * 4 }, (_, i) => `imported-${i}`);
    const h = createHarness({
      wanted: [...shielded, 'eligible'].map((id) => albumRow({ albumId: id })),
      recentlyImported: new Set(shielded),
    });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary.candidates).toBe(1);
    expect(h.markSearchedCalls).toEqual([['eligible']]);
  });

  it('builds the "artist album" query at mediaType music', async () => {
    const h = createHarness({
      wanted: [albumRow()],
      searchResults: [],
    });
    await runMusicWantedSearch(h.deps, logger);
    expect(h.searchRequests).toEqual([
      { query: 'Radiohead Ok Computer', mediaType: 'music', limit: 25 },
    ]);
  });
});

describe('runMusicWantedSearch — artist profile resolution', () => {
  it('reads the assigned artist profile once', async () => {
    const h = createHarness({
      wanted: [albumRow()],
      searchResults: [],
    });
    await runMusicWantedSearch(h.deps, logger);
    expect(h.profileGetCalls).toEqual([PROFILE_ID]);
  });

  it('caches the profile per artist assignment across the sweep', async () => {
    const h = createHarness({
      wanted: [
        albumRow({ albumId: 'album-1' }),
        albumRow({ albumId: 'album-2' }),
        albumRow({ albumId: 'album-3', artistQualityProfileId: OTHER_PROFILE_ID }),
      ],
      searchResults: [],
    });
    await runMusicWantedSearch(h.deps, logger);
    // Lidarr assigns profiles per artist (#41): two albums of one artist
    // share a single profile read; another artist's assignment is its own.
    expect(h.profileGetCalls).toEqual([PROFILE_ID, OTHER_PROFILE_ID]);
  });

  it('reads the default directly for an artist without an assigned profile', async () => {
    const h = createHarness({
      wanted: [albumRow({ artistQualityProfileId: null })],
      defaultProfile: profileRow({ id: DEFAULT_PROFILE_ID }),
      searchResults: [],
    });
    await runMusicWantedSearch(h.deps, logger);
    expect(h.profileGetCalls).toEqual([]);
  });

  it('falls back to the default when the assigned profile was deleted', async () => {
    const h = createHarness({
      wanted: [albumRow()],
      profile: null,
      defaultProfile: profileRow({ id: DEFAULT_PROFILE_ID }),
      searchResults: [release()],
    });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary.grabbed).toBe(1);
    expect(h.grabCalls).toHaveLength(1);
  });

  it('skips an album with no usable profile and never marks it searched', async () => {
    const h = createHarness({
      wanted: [albumRow({ artistQualityProfileId: null })],
      defaultProfile: null,
      searchResults: [release()],
    });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 1, searched: 0, grabbed: 0, skipped: 1 });
    expect(h.searchRequests).toHaveLength(0);
    // Skipped albums stay unsearched so a later profile fix retries them —
    // no album id is stamped (the store no-ops on the empty list).
    expect(h.markSearchedCalls.flat()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ albumId: expect.any(String) }),
      expect.any(String),
    );
  });

  it('skips an album whose stored profile qualities are unparseable', async () => {
    const h = createHarness({
      wanted: [albumRow()],
      profile: profileRow({ qualities: 'corrupt' }),
      searchResults: [release()],
    });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ searched: 0, grabbed: 0, skipped: 1 });
    expect(h.grabCalls).toHaveLength(0);
  });
});

describe('runMusicWantedSearch — release filtering', () => {
  it('grabs the best compliant release under the album scope', async () => {
    const album = albumRow({ albumId: ALBUM_ID });
    const h = createHarness({ wanted: [album], searchResults: [release()] });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 1, searched: 1, grabbed: 1 });
    expect(h.grabCalls).toHaveLength(1);
    const { request, episodeIds } = h.grabCalls[0]!;
    expect(request).toMatchObject({
      title: TITLE_OK,
      downloadUrl: MAGNET,
      guid: 'guid-1',
      size: 1024,
      seeders: 5,
      category: 3010,
      albumId: ALBUM_ID,
    });
    // The album scope rides the row itself — no episode mapping table.
    expect(episodeIds).toBeUndefined();
    expect(h.markSearchedCalls).toEqual([[ALBUM_ID]]);
  });

  it('skips releases that are not grabbable links', async () => {
    const h = createHarness({
      wanted: [albumRow()],
      searchResults: [release({ downloadUrl: 'https://indexer.example/getnzb?id=1.nzb' })],
    });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ searched: 1, grabbed: 0 });
    expect(h.grabCalls).toHaveLength(0);
  });

  it('skips releases that don\'t name both the artist and the album', async () => {
    // The other album by the same artist: the album name is absent.
    const otherAlbum = createHarness({
      wanted: [albumRow()],
      searchResults: [release({ title: TITLE_OTHER_ALBUM })],
    });
    expect((await runMusicWantedSearch(otherAlbum.deps, logger)).grabbed).toBe(0);
    expect(otherAlbum.grabCalls).toHaveLength(0);

    // The album title without the artist: a one-entity release never
    // auto-grabs (the never-guess posture).
    const albumOnly = createHarness({
      wanted: [albumRow()],
      searchResults: [release({ title: TITLE_ALBUM_ONLY })],
    });
    expect((await runMusicWantedSearch(albumOnly.deps, logger)).grabbed).toBe(0);
    expect(albumOnly.grabCalls).toHaveLength(0);
  });

  it('matches whole tokens only — "Ok Computerize" is not "Ok Computer"', async () => {
    const h = createHarness({
      wanted: [albumRow()],
      searchResults: [release({ title: TITLE_SUBSTRING_TRAP })],
    });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ searched: 1, grabbed: 0 });
    expect(h.grabCalls).toHaveLength(0);
  });

  it('grabs a reissue despite the differing year token — there is no year rule', async () => {
    // Reissues and editions of a tracked album are legitimate grabs (#161
    // — a 2021 remaster of a 1997 album is not a "remake").
    const h = createHarness({
      wanted: [albumRow()],
      searchResults: [release({ title: TITLE_REISSUE })],
    });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary.grabbed).toBe(1);
    expect(h.grabCalls[0]!.request.title).toBe(TITLE_REISSUE);
  });

  it('skips releases outside the quality profile and ungraded releases', async () => {
    const wrongFormat = createHarness({
      wanted: [albumRow()],
      searchResults: [release({ title: TITLE_MP3 })],
    });
    await runMusicWantedSearch(wrongFormat.deps, logger);
    expect(wrongFormat.grabCalls).toHaveLength(0);

    const ungraded = createHarness({
      wanted: [albumRow()],
      searchResults: [release({ title: TITLE_UNGRADED })],
    });
    await runMusicWantedSearch(ungraded.deps, logger);
    expect(ungraded.grabCalls).toHaveLength(0);
  });

  it('passes the matched releases guids to the music-module dedupe lookup', async () => {
    const h = createHarness({
      wanted: [albumRow()],
      searchResults: [release({ guid: 'guid-a' }), release({ guid: 'guid-b', title: TITLE_OK_ALT })],
    });
    await runMusicWantedSearch(h.deps, logger);
    expect(h.grabsByGuidsModules).toEqual(['music']);
    expect(h.grabsByGuidsGuids).toEqual([['guid-a', 'guid-b']]);
  });
});

describe('runMusicWantedSearch — best-release selection', () => {
  it('prefers more seeders over a larger file', async () => {
    const low = release({ title: TITLE_OK, seeders: 3, size: 5000, guid: 'guid-low' });
    const high = release({ title: TITLE_OK_ALT, seeders: 9, size: 100, guid: 'guid-high' });
    const h = createHarness({ wanted: [albumRow()], searchResults: [low, high] });
    await runMusicWantedSearch(h.deps, logger);
    expect(h.grabCalls[0]!.request.title).toBe(TITLE_OK_ALT);
  });

  it('breaks seeders ties with the larger file', async () => {
    const small = release({ title: TITLE_OK, seeders: 5, size: 100, guid: 'guid-small' });
    const large = release({ title: TITLE_OK_ALT, seeders: 5, size: 900, guid: 'guid-large' });
    const h = createHarness({ wanted: [albumRow()], searchResults: [small, large] });
    await runMusicWantedSearch(h.deps, logger);
    expect(h.grabCalls[0]!.request.title).toBe(TITLE_OK_ALT);
  });

  it('breaks full ties deterministically by title order', async () => {
    // Equal seeders and size: the lexicographically smaller title wins, in
    // either feed order.
    const rsr = release({ title: TITLE_OK_ALT, seeders: 5, size: 100, guid: 'guid-rsr' });
    const plain = release({ title: TITLE_OK, seeders: 5, size: 100, guid: 'guid-plain' });
    const forward = createHarness({ wanted: [albumRow()], searchResults: [rsr, plain] });
    await runMusicWantedSearch(forward.deps, logger);
    const backward = createHarness({ wanted: [albumRow()], searchResults: [plain, rsr] });
    await runMusicWantedSearch(backward.deps, logger);
    // TITLE_OK ("...[FLAC]") < TITLE_OK_ALT ("...[FLAC] - RSR") lexicographically.
    expect(forward.grabCalls[0]!.request.title).toBe(TITLE_OK);
    expect(backward.grabCalls[0]!.request.title).toBe(TITLE_OK);
  });
});

describe('runMusicWantedSearch — guid dedupe', () => {
  const existingGrab = (
    status: GrabVerdict['status'],
    ageMs: number,
    reason: string | null = null,
  ) => new Map([['guid-1', { status, reason, createdAt: new Date(Date.now() - ageMs) }]]);

  it('never re-grabs a sent or imported release', async () => {
    for (const status of ['sent', 'imported'] as const) {
      const h = createHarness({
        wanted: [albumRow()],
        searchResults: [release()],
        grabsByGuids: existingGrab(status, 0),
      });
      const summary = await runMusicWantedSearch(h.deps, logger);
      expect(summary.grabbed, status).toBe(0);
      expect(h.grabCalls, status).toHaveLength(0);
    }
  });

  it('never re-grabs an expired release, however long ago it was grabbed (#281)', async () => {
    for (const reason of ['torrent_gone', 'stale']) {
      const blocked = createHarness({
        wanted: [albumRow()],
        searchResults: [release()],
        grabsByGuids: existingGrab('failed', MUSIC_FAILED_GRAB_COOLDOWN_MS * 30, reason),
      });
      expect((await runMusicWantedSearch(blocked.deps, logger)).grabbed, reason).toBe(0);
      expect(blocked.grabCalls, reason).toHaveLength(0);
    }
  });

  it('blocks a failed release only inside the cooldown', async () => {
    const blocked = createHarness({
      wanted: [albumRow()],
      searchResults: [release()],
      grabsByGuids: existingGrab('failed', 0),
    });
    expect((await runMusicWantedSearch(blocked.deps, logger)).grabbed).toBe(0);
    expect(blocked.grabCalls).toHaveLength(0);

    const retried = createHarness({
      wanted: [albumRow()],
      searchResults: [release()],
      grabsByGuids: existingGrab('failed', MUSIC_FAILED_GRAB_COOLDOWN_MS + 60_000),
    });
    expect((await runMusicWantedSearch(retried.deps, logger)).grabbed).toBe(1);
    expect(retried.grabCalls).toHaveLength(1);
  });

  it('re-grabs a guid-less release the album state does not block', async () => {
    // No guid → no dedupe possible; the in-flight guard is the only one.
    const h = createHarness({
      wanted: [albumRow()],
      searchResults: [release({ guid: null })],
    });
    expect((await runMusicWantedSearch(h.deps, logger)).grabbed).toBe(1);
    expect(h.grabCalls[0]!.request.guid).toBe(null);
  });
});

describe('runMusicWantedSearch — error isolation', () => {
  it('counts a failed album without sinking the sweep', async () => {
    const failing = albumRow({ albumId: 'album-fail', artistName: 'Artist One' });
    const succeeding = albumRow({ albumId: 'album-ok' });
    const h = createHarness({
      wanted: [failing, succeeding],
      // The first album's search throws; the second gets a compliant
      // release that is grabbed.
      searchResults: (query) => {
        if (query.startsWith('Artist One')) {
          throw new Error('indexer down');
        }
        return [release()];
      },
    });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 2, searched: 1, grabbed: 1, errors: 1 });
    // The failed album is still marked searched so the cooldown applies.
    expect(h.markSearchedCalls).toEqual([[failing.albumId, succeeding.albumId]]);
  });

  it('counts a failed grab and still marks the album searched', async () => {
    const h = createHarness({
      wanted: [albumRow()],
      searchResults: [release()],
      grabError: new Error('client unreachable'),
    });
    const summary = await runMusicWantedSearch(h.deps, logger);
    expect(summary).toMatchObject({ candidates: 1, searched: 0, grabbed: 0, errors: 1 });
    expect(h.markSearchedCalls).toHaveLength(1);
    // The grab failure is logged with a static reason code, never the message.
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'internal_error' }),
      expect.any(String),
    );
  });
});