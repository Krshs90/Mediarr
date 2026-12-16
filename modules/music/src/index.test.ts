import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ModuleContext } from '@mediarr/module-api';
import type { MusicMetadataProvider } from './metadata/types.js';
import { MusicMetadataError } from './metadata/types.js';
import type {
  MusicAlbumLibraryRow,
  MusicAlbumTrackRow,
  MusicArtistLibraryRow,
  MusicLibraryStore,
  MusicQualityProfileRow,
  MusicTrackCandidateRow,
} from './library/store.js';
import { createMusicModule } from './index.js';

// The metadata routes don't touch the module context; a stub satisfies the
// MediarrModule contract for mounting (same posture as the movies module).
const stubCtx = {
  db: undefined as never,
  logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  enqueueJob: async () => '',
} as ModuleContext;

function fakeProvider(overrides: Partial<MusicMetadataProvider> = {}): MusicMetadataProvider {
  return {
    searchArtists: vi.fn().mockResolvedValue([]),
    getArtist: vi.fn().mockResolvedValue(null),
    getAlbum: vi.fn().mockResolvedValue(null),
    getRelease: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

const ARTIST_MBID = 'b10bbbfc-cf9e-42e4-be9e-49eafdd54694';
const GROUP_MBID = 'f705d323-0008-45e0-b631-f41f3e7189de';
const RELEASE_MBID = '4d5b1d6f-9d3a-4d31-8d5e-31a5b8f0c2b1';
const ARTIST_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const ALBUM_ID = 'f6e5d4c3-b2a1-4978-8675-4321fedcba98';

// Full-store fake with vi.fn stubs — the library interface grew with the
// #42 reads, so tests feed the rows they need (upgradeCandidates/profiles)
// or override the read methods they assert on directly.
function fakeLibraryStore(
  options: {
    upgradeCandidates?: MusicTrackCandidateRow[];
    profiles?: MusicQualityProfileRow[];
  } & Partial<MusicLibraryStore> = {},
): MusicLibraryStore {
  return {
    listUpgradeCandidateTracks: vi.fn(async () => options.upgradeCandidates ?? []),
    listQualityProfiles: vi.fn(async () => options.profiles ?? []),
    listArtists: vi.fn(async () => [] as MusicArtistLibraryRow[]),
    getArtistWithAlbums: vi.fn(async () => null),
    getAlbumWithTracks: vi.fn(async () => null),
    ...options,
  };
}

function artistRow(overrides: Partial<MusicArtistLibraryRow> = {}): MusicArtistLibraryRow {
  return {
    id: ARTIST_ID,
    artistMbid: ARTIST_MBID,
    name: 'The Beatels',
    sortName: 'Beatels, The',
    monitored: true,
    path: null,
    qualityProfileId: null,
    // Artwork decision inputs (issue #172): no link by default.
    mediaItemId: null,
    mediaItemThumbKey: null,
    createdAt: new Date('2026-12-15T00:00:00.000Z'),
    ...overrides,
  };
}

function albumRow(overrides: Partial<MusicAlbumLibraryRow> = {}): MusicAlbumLibraryRow {
  return {
    id: ALBUM_ID,
    artistId: ARTIST_ID,
    title: 'Please Please Me',
    releaseMbid: RELEASE_MBID,
    releaseGroupId: GROUP_MBID,
    year: 1963,
    monitored: true,
    mediaItemId: 'mi-1',
    // Linked but imageless by default — the link alone emits no artworkUrl.
    mediaItemThumbKey: null,
    // Albums carry no grade of their own (v1) — the slot stays null.
    quality: null,
    createdAt: new Date('2026-12-15T00:00:00.000Z'),
    ...overrides,
  };
}

function trackRow(overrides: Partial<MusicAlbumTrackRow> = {}): MusicAlbumTrackRow {
  return {
    id: 'track-1',
    albumId: ALBUM_ID,
    discNumber: 1,
    trackNumber: 1,
    title: 'Love Me Do',
    durationMs: 124_000,
    isrc: null,
    mediaItemId: 'mi-2',
    filePath: '/data/media/music/album/01 - Love Me Do.flac',
    quality: { format: 'flac', bitrateKbps: null, gradedFrom: 'filename' },
    ...overrides,
  };
}

const ARTIST = {
  artistMbid: ARTIST_MBID,
  name: 'The Beatels',
  sortName: 'Beatels, The',
  disambiguation: null,
  type: 'Group',
  country: 'GB',
  beginDate: '1990',
  releases: [],
};

const ALBUM = {
  releaseGroupId: GROUP_MBID,
  title: 'Some Album',
  disambiguation: null,
  firstReleaseYear: 1991,
  coverArtUrl: 'https://archive.example/front-500.jpg',
  releases: [],
};

const RELEASE = {
  releaseMbid: RELEASE_MBID,
  title: 'Some Album',
  date: '1991-05-14',
  country: 'GB',
  media: [],
};

let baseUrl: string;
const servers: Server[] = [];

async function mount(router: Router): Promise<string> {
  const app = express();
  // The server mounts the module router as-is (under /api/v1/modules/music),
  // so routes keep their own /metadata prefix here too.
  app.use(router);
  // Mirrors apps/server/src/app.ts: unhandled errors become a static 500.
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

beforeAll(async () => {
  baseUrl = await mount(createMusicModule().createRouter(stubCtx));
});

afterAll(async () => {
  await Promise.all(
    servers.map(
      (server) => new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
});

describe('music module wiring', () => {
  it('exposes the music descriptor', () => {
    const mod = createMusicModule();
    expect(mod.descriptor.id).toBe('music');
    expect(mod.descriptor.name).toBe('Music');
    expect(mod.descriptor.version).toBe('0.1.0');
  });

  it('builds a provider without any configuration — MusicBrainz is anonymous', async () => {
    // The default module has a real client; a route call that fails
    // validation answers 400 before the provider runs, so no network is
    // touched here (the movies module answers 503 in this spot because
    // TMDB requires a key — music has no such path).
    const res = await fetch(`${baseUrl}/metadata/search?q=`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_query' });
  });
});

describe('music metadata routes with a provider', () => {
  it('passes a validated query to searchArtists and returns its hits', async () => {
    const provider = fakeProvider({
      searchArtists: vi.fn().mockResolvedValue([
        { artistMbid: ARTIST_MBID, name: 'The Beatels', disambiguation: null, score: 92 },
      ]),
    });
    const url = await mount(createMusicModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/search?q=%20the%20beatels%20`);
    expect(res.status).toBe(200);
    expect(provider.searchArtists).toHaveBeenCalledWith('the beatels');
    await expect(res.json()).resolves.toEqual([
      { artistMbid: ARTIST_MBID, name: 'The Beatels', disambiguation: null, score: 92 },
    ]);
  });

  it('rejects missing, empty and oversized queries with 400 invalid_query', async () => {
    const provider = fakeProvider();
    const url = await mount(createMusicModule({ metadataProvider: provider }).createRouter(stubCtx));

    for (const q of ['', '   ', `x`.repeat(101)]) {
      const suffix = q === '' ? '' : `?q=${encodeURIComponent(q)}`;
      const res = await fetch(`${url}/metadata/search${suffix}`);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_query' });
    }
    expect(provider.searchArtists).not.toHaveBeenCalled();
  });

  it('returns artist details for a validated MBID', async () => {
    const provider = fakeProvider({ getArtist: vi.fn().mockResolvedValue(ARTIST) });
    const url = await mount(createMusicModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/artist/${ARTIST_MBID}`);
    expect(res.status).toBe(200);
    expect(provider.getArtist).toHaveBeenCalledWith(ARTIST_MBID);
    await expect(res.json()).resolves.toEqual(ARTIST);
  });

  it('maps a missing artist to 404 not_found', async () => {
    const provider = fakeProvider({ getArtist: vi.fn().mockResolvedValue(null) });
    const url = await mount(createMusicModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/artist/${ARTIST_MBID}`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects non-uuid artist MBIDs with 400 invalid_artist_mbid', async () => {
    const provider = fakeProvider();
    const url = await mount(createMusicModule({ metadataProvider: provider }).createRouter(stubCtx));

    for (const mbid of ['abc', `${ARTIST_MBID}-extra`, '']) {
      const res = await fetch(`${url}/metadata/artist/${mbid || 'x'}`);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_artist_mbid' });
    }
    expect(provider.getArtist).not.toHaveBeenCalled();
  });

  it('returns album details (with cover art) for a validated release-group MBID', async () => {
    const provider = fakeProvider({ getAlbum: vi.fn().mockResolvedValue(ALBUM) });
    const url = await mount(createMusicModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/album/${GROUP_MBID}`);
    expect(res.status).toBe(200);
    expect(provider.getAlbum).toHaveBeenCalledWith(GROUP_MBID);
    await expect(res.json()).resolves.toEqual(ALBUM);
  });

  it('maps a missing album to 404 not_found', async () => {
    const provider = fakeProvider({ getAlbum: vi.fn().mockResolvedValue(null) });
    const url = await mount(createMusicModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/album/${GROUP_MBID}`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects malformed release-group MBIDs with 400 invalid_release_group_id', async () => {
    const provider = fakeProvider();
    const url = await mount(createMusicModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/album/not-a-uuid`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_release_group_id' });
    expect(provider.getAlbum).not.toHaveBeenCalled();
  });

  it('returns release details for a validated release MBID', async () => {
    const provider = fakeProvider({ getRelease: vi.fn().mockResolvedValue(RELEASE) });
    const url = await mount(createMusicModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/release/${RELEASE_MBID}`);
    expect(res.status).toBe(200);
    expect(provider.getRelease).toHaveBeenCalledWith(RELEASE_MBID);
    await expect(res.json()).resolves.toEqual(RELEASE);
  });

  it('maps a missing release to 404 not_found', async () => {
    const provider = fakeProvider({ getRelease: vi.fn().mockResolvedValue(null) });
    const url = await mount(createMusicModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/release/${RELEASE_MBID}`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects malformed release MBIDs with 400 invalid_release_mbid', async () => {
    const provider = fakeProvider();
    const url = await mount(createMusicModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/release/12345`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_release_mbid' });
    expect(provider.getRelease).not.toHaveBeenCalled();
  });

  it('maps provider reason codes to their HTTP statuses', async () => {
    const cases: Array<[MusicMetadataError, number]> = [
      [new MusicMetadataError('not_found'), 404],
      [new MusicMetadataError('rate_limited'), 429],
      [new MusicMetadataError('upstream'), 502],
      [new MusicMetadataError('timeout'), 502],
      [new MusicMetadataError('unreachable'), 502],
      [new MusicMetadataError('invalid_response'), 502],
    ];
    for (const [error, status] of cases) {
      const provider = fakeProvider({ searchArtists: vi.fn().mockRejectedValue(error) });
      const url = await mount(createMusicModule({ metadataProvider: provider }).createRouter(stubCtx));

      const res = await fetch(`${url}/metadata/search?q=x`);
      expect(res.status).toBe(status);
      await expect(res.json()).resolves.toEqual({ error: error.reason });
    }
  });

  it('lets unknown errors fall through to the server error handler', async () => {
    const provider = fakeProvider({
      searchArtists: vi.fn().mockRejectedValue(new Error('boom')),
    });
    const url = await mount(createMusicModule({ metadataProvider: provider }).createRouter(stubCtx));

    const res = await fetch(`${url}/metadata/search?q=x`);
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: 'internal_error' });
  });
});

describe('GET /wanted (issue #41)', () => {
  it('answers with the selected upgrade candidates as track DTOs', async () => {
    const store = fakeLibraryStore({
      upgradeCandidates: [
        {
          id: 'track-1',
          albumId: 'album-1',
          discNumber: 1,
          trackNumber: 1,
          title: 'Love Me Do',
          durationMs: null,
          isrc: null,
          mediaItemId: 'mi-1',
          filePath: '/data/media/music/album/01 - Love Me Do.mp3',
          quality: { format: 'mp3', bitrateKbps: null, gradedFrom: 'filename' },
          artistQualityProfileId: null,
          artistName: 'The Beatels',
          albumTitle: 'Please Please Me',
        },
      ],
      profiles: [
        {
          id: 'qp-1',
          name: 'Any',
          isDefault: true,
          qualities: [{ format: 'flac' }],
          upgradeAllowed: true,
          createdAt: new Date('2026-12-15T00:00:00.000Z'),
        },
      ],
    });
    const url = await mount(
      createMusicModule({ metadataProvider: fakeProvider(), libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/wanted`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      upgradeCandidates: [
        {
          id: 'track-1',
          albumId: 'album-1',
          discNumber: 1,
          trackNumber: 1,
          title: 'Love Me Do',
          durationMs: null,
          isrc: null,
          mediaItemId: 'mi-1',
          filePath: '/data/media/music/album/01 - Love Me Do.mp3',
          quality: { format: 'mp3', bitrateKbps: null, gradedFrom: 'filename' },
          artistName: 'The Beatels',
          albumTitle: 'Please Please Me',
        },
      ],
    });
  });

  it('answers with an empty list when nothing is below the cutoff', async () => {
    const url = await mount(
      createMusicModule({
        metadataProvider: fakeProvider(),
        libraryStore: fakeLibraryStore(),
      }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/wanted`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ upgradeCandidates: [] });
  });
});

describe('GET /library (issue #42)', () => {
  it('answers with the artist grid as DTOs', async () => {
    const store = fakeLibraryStore({ listArtists: vi.fn(async () => [artistRow()]) });
    const url = await mount(
      createMusicModule({ metadataProvider: fakeProvider(), libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/library`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      artists: [
        {
          id: ARTIST_ID,
          artistMbid: ARTIST_MBID,
          name: 'The Beatels',
          sortName: 'Beatels, The',
          monitored: true,
          path: null,
          qualityProfileId: null,
          artworkUrl: null,
          createdAt: '2026-12-15T00:00:00.000Z',
        },
      ],
    });
  });

  it('emits artworkUrl only for rows linked to an item that carries an image (#172)', async () => {
    const store = fakeLibraryStore({
      getArtistWithAlbums: vi.fn(async () => ({
        artist: artistRow({ mediaItemId: 'mi-9', mediaItemThumbKey: 'tag-artist' }),
        albums: [
          albumRow({ mediaItemThumbKey: 'tag-album' }),
          albumRow({ id: 'album-2', mediaItemId: null, mediaItemThumbKey: null }),
        ],
      })),
    });
    const url = await mount(
      createMusicModule({ metadataProvider: fakeProvider(), libraryStore: store }).createRouter(
        stubCtx,
      ),
    );

    const res = await fetch(`${url}/library/${ARTIST_ID}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      artist: { artworkUrl: string | null };
      albums: Array<{ artworkUrl: string | null }>;
    };
    expect(body.artist.artworkUrl).toBe('/api/v1/media-servers/items/mi-9/artwork');
    // Linked WITH a thumb: the album's own link emits its URL…
    expect(body.albums[0]?.artworkUrl).toBe('/api/v1/media-servers/items/mi-1/artwork');
    // …and an unlinked row emits none, even inside the same response.
    expect(body.albums[1]?.artworkUrl).toBeNull();
  });

  it('answers with an empty list when no artists are tracked', async () => {
    const url = await mount(
      createMusicModule({ metadataProvider: fakeProvider(), libraryStore: fakeLibraryStore() }).createRouter(
        stubCtx,
      ),
    );

    const res = await fetch(`${url}/library`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ artists: [] });
  });
});

describe('GET /library/:artistId (issue #42)', () => {
  it('answers with the artist and its albums', async () => {
    const store = fakeLibraryStore({
      getArtistWithAlbums: vi.fn(async () => ({ artist: artistRow(), albums: [albumRow()] })),
    });
    const url = await mount(
      createMusicModule({ metadataProvider: fakeProvider(), libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/library/${ARTIST_ID}`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      artist: {
        id: ARTIST_ID,
        artistMbid: ARTIST_MBID,
        name: 'The Beatels',
        sortName: 'Beatels, The',
        monitored: true,
        path: null,
        qualityProfileId: null,
        artworkUrl: null,
        createdAt: '2026-12-15T00:00:00.000Z',
      },
      albums: [
        {
          id: ALBUM_ID,
          artistId: ARTIST_ID,
          title: 'Please Please Me',
          releaseMbid: RELEASE_MBID,
          releaseGroupId: GROUP_MBID,
          year: 1963,
          monitored: true,
          mediaItemId: 'mi-1',
          // Linked but imageless: no URL, the web tile falls back.
          artworkUrl: null,
          quality: null,
          createdAt: '2026-12-15T00:00:00.000Z',
        },
      ],
    });
    expect(store.getArtistWithAlbums).toHaveBeenCalledWith(ARTIST_ID);
  });

  it('answers 404 not_found for an absent artist', async () => {
    const url = await mount(
      createMusicModule({ metadataProvider: fakeProvider(), libraryStore: fakeLibraryStore() }).createRouter(
        stubCtx,
      ),
    );

    const res = await fetch(`${url}/library/${ARTIST_ID}`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects a non-uuid artist id with 400 invalid_artist_id', async () => {
    const store = fakeLibraryStore();
    const url = await mount(
      createMusicModule({ metadataProvider: fakeProvider(), libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/library/not-a-uuid`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_artist_id' });
    expect(store.getArtistWithAlbums).not.toHaveBeenCalled();
  });
});

describe('GET /albums/:albumId (issue #42)', () => {
  it('answers with the album and its tracks, serializing the quality slot', async () => {
    const store = fakeLibraryStore({
      getAlbumWithTracks: vi.fn(async () => ({
        album: albumRow(),
        tracks: [trackRow(), trackRow({ id: 'track-2', trackNumber: null, quality: 'garbage' })],
      })),
    });
    const url = await mount(
      createMusicModule({ metadataProvider: fakeProvider(), libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/albums/${ALBUM_ID}`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      album: {
        id: ALBUM_ID,
        artistId: ARTIST_ID,
        title: 'Please Please Me',
        releaseMbid: RELEASE_MBID,
        releaseGroupId: GROUP_MBID,
        year: 1963,
        monitored: true,
        mediaItemId: 'mi-1',
        artworkUrl: null,
        quality: null,
        createdAt: '2026-12-15T00:00:00.000Z',
      },
      tracks: [
        {
          id: 'track-1',
          albumId: ALBUM_ID,
          discNumber: 1,
          trackNumber: 1,
          title: 'Love Me Do',
          durationMs: 124_000,
          isrc: null,
          mediaItemId: 'mi-2',
          filePath: '/data/media/music/album/01 - Love Me Do.flac',
          quality: { format: 'flac', bitrateKbps: null, gradedFrom: 'filename' },
        },
        {
          id: 'track-2',
          albumId: ALBUM_ID,
          discNumber: 1,
          trackNumber: null,
          title: 'Love Me Do',
          durationMs: 124_000,
          isrc: null,
          mediaItemId: 'mi-2',
          filePath: '/data/media/music/album/01 - Love Me Do.flac',
          // The unvalidatable jsonb slot renders as ungraded, never garbage.
          quality: null,
        },
      ],
    });
    expect(store.getAlbumWithTracks).toHaveBeenCalledWith(ALBUM_ID);
  });

  it('answers 404 not_found for an absent album', async () => {
    const url = await mount(
      createMusicModule({ metadataProvider: fakeProvider(), libraryStore: fakeLibraryStore() }).createRouter(
        stubCtx,
      ),
    );

    const res = await fetch(`${url}/albums/${ALBUM_ID}`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('rejects a non-uuid album id with 400 invalid_album_id', async () => {
    const store = fakeLibraryStore();
    const url = await mount(
      createMusicModule({ metadataProvider: fakeProvider(), libraryStore: store }).createRouter(stubCtx),
    );

    const res = await fetch(`${url}/albums/not-a-uuid`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_album_id' });
    expect(store.getAlbumWithTracks).not.toHaveBeenCalled();
  });
});

describe('music release search (issue #42)', () => {
  function ctxWithIndexerSearch(search: { search: (query: { query: string; mediaType: string; limit?: number }) => Promise<unknown> }): ModuleContext {
    return { ...stubCtx, indexerSearch: search } as ModuleContext;
  }

  it('answers 503 indexer_search_unavailable without the capability wired', async () => {
    const url = await mount(createMusicModule().createRouter(stubCtx));

    const res = await fetch(`${url}/releases/search?q=the beatels`);
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: 'indexer_search_unavailable' });
  });

  it('routes the query at mediaType "music" and passes the response through', async () => {
    const search = vi.fn().mockResolvedValue({ results: [], errors: [] });
    const url = await mount(
      createMusicModule().createRouter(ctxWithIndexerSearch({ search })),
    );

    const res = await fetch(`${url}/releases/search?q=%20the%20beatels%20&limit=25`);
    expect(res.status).toBe(200);
    expect(search).toHaveBeenCalledWith({
      query: 'the beatels',
      mediaType: 'music',
      limit: 25,
    });
    await expect(res.json()).resolves.toEqual({ results: [], errors: [] });
  });

  it('rejects missing, empty and oversized queries with 400 invalid_query', async () => {
    const search = vi.fn().mockResolvedValue({ results: [], errors: [] });
    const url = await mount(
      createMusicModule().createRouter(ctxWithIndexerSearch({ search })),
    );

    for (const q of ['', '   ', `x`.repeat(201)]) {
      const res = await fetch(`${url}/releases/search?q=${encodeURIComponent(q)}`);
      expect(res.status, JSON.stringify(q)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_query' });
    }
    const missing = await fetch(`${url}/releases/search`);
    expect(missing.status).toBe(400);
    expect(search).not.toHaveBeenCalled();
  });
});