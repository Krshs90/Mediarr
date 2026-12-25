import { describe, expect, it, vi } from 'vitest';
import type { MusicFileQuality } from '@mediarr/shared';
import { longestPathContainer, runMusicImport } from './engine.js';
import type {
  MusicAlbumRow,
  MusicContainerItemRow,
  MusicImportItemRow,
  MusicImportStore,
} from './store.js';

interface FakeArtist {
  id: string;
  name: string;
  artistMbid: string | null;
}

interface FakeAlbum {
  id: string;
  artistId: string;
  title: string;
  year: number | null;
  releaseGroupId: string | null;
}

/**
 * A tracked track row, mirroring music_tracks' shape (#293). The fake's
 * upsert maintains these so deleteStaleTracksForItem has real state to
 * prune — keyed by (albumId, discNumber, trackNumber) like the real
 * ON CONFLICT target.
 */
interface FakeTrack {
  albumId: string;
  discNumber: number;
  trackNumber: number;
  title: string;
  durationMs: number | null;
  quality: MusicFileQuality | null;
  mediaItemId: string;
  filePath: string;
}

interface FakeState {
  items: MusicImportItemRow[];
  artists: FakeArtist[];
  albums: FakeAlbum[];
  /** Tracked track rows the upsert/stale-prune cycle maintains (#293). */
  tracks: FakeTrack[];
  /** Synced container items the engine may link rows to (issue #172). */
  containers: MusicContainerItemRow[];
  /** Recorded links, mirroring the real store's set-when-null contract. */
  artistLinks: Array<{ artistId: string; mediaItemId: string }>;
  albumLinks: Array<{ albumId: string; mediaItemId: string }>;
  /** Recorded MBID backfills, same set-when-null contract (issue #173). */
  artistMbidBackfills: Array<{ artistId: string; artistMbid: string }>;
  albumMbidBackfills: Array<{ albumId: string; releaseGroupId: string }>;
  writes: Array<{
    albumId: string;
    discNumber: number;
    trackNumber: number;
    title: string;
    durationMs: number | null;
    quality: MusicFileQuality | null;
    mediaItemId: string;
    filePath: string;
  }>;
}

function fakeStore(state: Partial<FakeState> = {}): MusicImportStore & { state: FakeState } {
  const full: FakeState = {
    items: [],
    artists: [],
    albums: [],
    tracks: [],
    containers: [],
    artistLinks: [],
    albumLinks: [],
    artistMbidBackfills: [],
    albumMbidBackfills: [],
    writes: [],
    ...state,
  };
  let nextArtistId = 1;
  let nextAlbumId = 1;
  const albumRow = (album: FakeAlbum): MusicAlbumRow => ({
    ...album,
    mediaItemId: full.albumLinks.find((link) => link.albumId === album.id)?.mediaItemId ?? null,
  });
  const store: MusicImportStore & { state: FakeState } = {
    state: full,
    listMusicAudioItems: vi.fn(async () => full.items),
    listMusicContainerItems: vi.fn(async () => full.containers),
    linkArtistMediaItem: vi.fn(async (artistId: string, mediaItemId: string) => {
      if (full.artistLinks.some((link) => link.artistId === artistId)) {
        return false;
      }
      full.artistLinks.push({ artistId, mediaItemId });
      return true;
    }),
    linkAlbumMediaItem: vi.fn(async (albumId: string, mediaItemId: string) => {
      if (full.albumLinks.some((link) => link.albumId === albumId)) {
        return false;
      }
      full.albumLinks.push({ albumId, mediaItemId });
      return true;
    }),
    backfillArtistMbid: vi.fn(async (artistId: string, artistMbid: string) => {
      const artist = full.artists.find((candidate) => candidate.id === artistId);
      if (!artist || artist.artistMbid !== null) {
        return false;
      }
      artist.artistMbid = artistMbid;
      full.artistMbidBackfills.push({ artistId, artistMbid });
      return true;
    }),
    backfillAlbumReleaseGroupId: vi.fn(async (albumId: string, releaseGroupId: string) => {
      const album = full.albums.find((candidate) => candidate.id === albumId);
      if (!album || album.releaseGroupId !== null) {
        return false;
      }
      album.releaseGroupId = releaseGroupId;
      full.albumMbidBackfills.push({ albumId, releaseGroupId });
      return true;
    }),
    findArtistByMbid: vi.fn(async (artistMbid: string) => {
      const match = full.artists.find((artist) => artist.artistMbid === artistMbid) ?? null;
      return match ? { id: match.id, name: match.name } : null;
    }),
    findArtistByName: vi.fn(async (name: string) => {
      const match = full.artists.find((artist) => artist.name === name) ?? null;
      return match ? { id: match.id, name: match.name } : null;
    }),
    createArtist: vi.fn(async (row: { name: string; artistMbid: string | null }) => {
      const created = { id: `artist-${nextArtistId++}`, ...row };
      full.artists.push(created);
      return { id: created.id, name: created.name };
    }),
    findAlbumByReleaseGroupId: vi.fn(async (releaseGroupId: string) => {
      const match = full.albums.find((album) => album.releaseGroupId === releaseGroupId) ?? null;
      return match ? albumRow(match) : null;
    }),
    findAlbumsByTitle: vi.fn(async (artistId: string, title: string) =>
      full.albums
        .filter((album) => album.artistId === artistId && album.title === title)
        .map(albumRow),
    ),
    createAlbum: vi.fn(
      async (row: { artistId: string; title: string; year: number | null; releaseGroupId: string | null }) => {
        const created = { id: `album-${nextAlbumId++}`, ...row };
        full.albums.push(created);
        return albumRow(created);
      },
    ),
    upsertTrack: vi.fn(async (write: FakeState['writes'][number]) => {
      full.writes.push(write);
      // Mirrors the real store's ON CONFLICT (album, disc, track): refresh
      // the row at that tuple in place, or insert a new one (#293).
      const existing = full.tracks.find(
        (track) =>
          track.albumId === write.albumId &&
          track.discNumber === write.discNumber &&
          track.trackNumber === write.trackNumber,
      );
      if (existing !== undefined) {
        Object.assign(existing, write);
      } else {
        full.tracks.push({ ...write });
      }
    }),
    deleteStaleTracksForItem: vi.fn(
      async (mediaItemId: string, albumId: string, discNumber: number, trackNumber: number) => {
        // Mirrors the real store: rows linked to the item whose tuple no
        // longer matches the item's current attribution are stale (#293).
        const stale = full.tracks.filter(
          (track) =>
            track.mediaItemId === mediaItemId &&
            (track.albumId !== albumId ||
              track.discNumber !== discNumber ||
              track.trackNumber !== trackNumber),
        );
        full.tracks = full.tracks.filter((track) => !stale.includes(track));
        return stale.map((track) => track.albumId);
      },
    ),
    deleteAlbumIfEmpty: vi.fn(async (albumId: string) => {
      if (full.tracks.some((track) => track.albumId === albumId)) {
        return false;
      }
      const before = full.albums.length;
      full.albums = full.albums.filter((album) => album.id !== albumId);
      return full.albums.length < before;
    }),
  };
  return store;
}

function item(
  id: string,
  details: Record<string, unknown> | null,
  overrides: Partial<MusicImportItemRow> = {},
): MusicImportItemRow {
  return { id, title: 'Song', year: null, details, ...overrides };
}

function containerRow(
  id: string,
  contentType: 'musicartist' | 'musicalbum',
  filePath: string | null,
  providerIds: Record<string, unknown> | null = null,
): MusicContainerItemRow {
  return { id, contentType, filePath, providerIds };
}

describe('runMusicImport — attribution', () => {
  it('imports a fully-reported Kodi-style audio item', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/The Beatles - Please Please Me - 01 - Love Me Do.mp3',
          episodeNumber: 1,
          runTicks: 144_000_000,
        }, { title: 'Love Me Do' }),
      ],
    });
    const summary = await runMusicImport(store);

    expect(store.state.artists).toEqual([
      { id: 'artist-1', name: 'The Beatles', artistMbid: null },
    ]);
    expect(store.state.albums).toEqual([
      { id: 'album-1', artistId: 'artist-1', title: 'Please Please Me', year: null, releaseGroupId: null },
    ]);
    expect(store.state.writes).toEqual([
      {
        albumId: 'album-1',
        discNumber: 1,
        trackNumber: 1,
        title: 'Love Me Do',
        durationMs: 14_400,
        quality: { format: 'mp3', bitrateKbps: null, gradedFrom: 'filename' },
        mediaItemId: 'mi-1',
        filePath: '/data/media/music/The Beatles - Please Please Me - 01 - Love Me Do.mp3',
      },
    ]);
    expect(summary).toEqual({
      itemsScanned: 1,
      artistsCreated: 1,
      artistsMatched: 0,
      albumsCreated: 1,
      albumsMatched: 0,
      artistsLinked: 0,
      albumsLinked: 0,
      artistsMbidBackfilled: 0,
      albumsMbidBackfilled: 0,
      tracksWritten: 1,
      tracksGraded: 1,
      staleTracksRemoved: 0,
      albumsPruned: 0,
      albumsYearFromPath: 0,
      unparsed: [],
      parseSuccessRate: 1,
    });
  });

  it('attributes from the directory layout and backfills the year from the album directory', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/Daft Punk/Discovery (2001)/01 - One More Time.mp3',
          episodeNumber: 1,
        }, { title: 'One More Time' }),
      ],
    });
    const summary = await runMusicImport(store);

    expect(store.state.albums[0]).toMatchObject({ title: 'Discovery', year: 2001 });
    expect(store.state.artists[0]?.name).toBe('Daft Punk');
    expect(summary.albumsYearFromPath).toBe(1);
  });

  it('lets the server year win over the parsed directory year', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/media/music/Daft Punk/Discovery (2001)/01 - One More Time.mp3' }, { year: 1999 }),
      ],
    });
    const summary = await runMusicImport(store);

    expect(store.state.albums[0]?.year).toBe(1999);
    expect(summary.albumsYearFromPath).toBe(0);
  });

  it('lets server-reported numbering win over the filename (disc = ParentIndexNumber)', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/Artist/Album (2001)/05 - Track.mp3',
          episodeNumber: 7,
          seasonNumber: 2,
        }, { title: 'Track' }),
      ],
    });
    await runMusicImport(store);

    expect(store.state.writes[0]).toMatchObject({ discNumber: 2, trackNumber: 7 });
  });

  it('matches an artist by provider MBID without consulting the name', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/Whatever - Album - 01 - Song.mp3',
          providerIds: { MusicBrainzAlbumArtistId: 'mbid-artist-1' },
        }, { title: 'Song' }),
      ],
    });
    store.state.artists.push({ id: 'artist-9', name: 'The Beatles', artistMbid: 'mbid-artist-1' });
    const summary = await runMusicImport(store);

    expect(summary.artistsMatched).toBe(1);
    expect(summary.artistsCreated).toBe(0);
    expect(store.state.writes[0]?.albumId).toBeDefined();
    expect(store.state.albums[0]?.artistId).toBe('artist-9');
  });

  it('prefers the release-group MBID over the album MBID key order', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/Whatever - Album - 01 - Song.mp3',
          providerIds: {
            MusicBrainzAlbumId: 'mbid-album-x',
            MusicBrainzReleaseGroupId: 'mbid-rg-x',
          },
        }, { title: 'Song' }),
      ],
    });
    store.state.artists.push({ id: 'artist-9', name: 'Artist', artistMbid: null });
    store.state.albums.push({
      id: 'album-rg',
      artistId: 'artist-9',
      title: 'Different Edition Title',
      year: 2001,
      releaseGroupId: 'mbid-rg-x',
    });
    const summary = await runMusicImport(store);

    expect(summary.albumsMatched).toBe(1);
    expect(summary.albumsCreated).toBe(0);
    expect(store.state.writes[0]?.albumId).toBe('album-rg');
  });

  it('matches an artist by exact name when no provider id is reported', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/media/music/Some Artist/Album/01 - Song.mp3' }, { title: 'Song' })],
    });
    store.state.artists.push({ id: 'artist-9', name: 'Some Artist', artistMbid: null });
    const summary = await runMusicImport(store);

    expect(summary.artistsMatched).toBe(1);
    expect(store.state.artists).toHaveLength(1);
    expect(store.state.albums[0]?.artistId).toBe('artist-9');
  });

  it('matches a second item to the artist/album created for the same identity in one run', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/media/music/Artist/Album (2001)/01 - A.mp3', episodeNumber: 1 }),
        item('mi-2', { filePath: '/data/media/music/Artist/Album (2001)/02 - B.mp3', episodeNumber: 2 }),
      ],
    });
    const summary = await runMusicImport(store);

    expect(summary.artistsCreated).toBe(1);
    expect(summary.artistsMatched).toBe(1);
    expect(summary.albumsCreated).toBe(1);
    expect(summary.albumsMatched).toBe(1);
    expect(store.state.writes.map((write) => write.albumId)).toEqual(['album-1', 'album-1']);
  });

  it('breaks an edition tie with the server year', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/media/music/Artist/Same Title/01 - Song.mp3' }, { title: 'Song', year: 2009 }),
      ],
    });
    store.state.artists.push({ id: 'artist-9', name: 'Artist', artistMbid: null });
    store.state.albums.push(
      { id: 'album-1963', artistId: 'artist-9', title: 'Same Title', year: 1963, releaseGroupId: null },
      { id: 'album-2009', artistId: 'artist-9', title: 'Same Title', year: 2009, releaseGroupId: null },
    );
    const summary = await runMusicImport(store);

    expect(store.state.writes[0]?.albumId).toBe('album-2009');
    expect(summary.unparsed).toEqual([]);
  });

  it('breaks an edition tie with the parsed album-directory year when the server has none', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/media/music/Artist/Same Title (1963)/01 - Song.mp3' }, { title: 'Song' })],
    });
    store.state.artists.push({ id: 'artist-9', name: 'Artist', artistMbid: null });
    store.state.albums.push(
      { id: 'album-1963', artistId: 'artist-9', title: 'Same Title', year: 1963, releaseGroupId: null },
      { id: 'album-2009', artistId: 'artist-9', title: 'Same Title', year: 2009, releaseGroupId: null },
    );
    const summary = await runMusicImport(store);

    expect(store.state.writes[0]?.albumId).toBe('album-1963');
    expect(summary.unparsed).toEqual([]);
  });

  it('reports an unresolved title tie instead of guessing between editions', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/media/music/Artist/Same Title/01 - Song.mp3' }, { title: 'Song' })],
    });
    store.state.artists.push({ id: 'artist-9', name: 'Artist', artistMbid: null });
    store.state.albums.push(
      { id: 'album-1963', artistId: 'artist-9', title: 'Same Title', year: 1963, releaseGroupId: null },
      { id: 'album-2009', artistId: 'artist-9', title: 'Same Title', year: 2009, releaseGroupId: null },
    );
    const summary = await runMusicImport(store);

    expect(summary.unparsed).toEqual([{ itemId: 'mi-1', reason: 'ambiguous_title' }]);
    expect(store.state.writes).toEqual([]);
    expect(summary.parseSuccessRate).toBe(0);
  });

  it('creates separate albums when same-titled releases have different years (#276)', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          { filePath: '/data/media/music/Weezer/Weezer (1994)/01 - My Name Is Jonas.flac', episodeNumber: 1 },
          { title: 'My Name Is Jonas', year: 1994 },
        ),
        item(
          'mi-2',
          { filePath: '/data/media/music/Weezer/Weezer (2001)/01 - Don\'t Let Go.flac', episodeNumber: 1 },
          { title: "Don't Let Go", year: 2001 },
        ),
      ],
    });
    const summary = await runMusicImport(store);

    expect(summary.albumsCreated).toBe(2);
    expect(summary.albumsMatched).toBe(0);
    expect(summary.unparsed).toEqual([]);
    expect(store.state.albums.map((album) => ({ id: album.id, title: album.title, year: album.year }))).toEqual([
      { id: 'album-1', title: 'Weezer', year: 1994 },
      { id: 'album-2', title: 'Weezer', year: 2001 },
    ]);
    expect(store.state.writes.map((write) => write.albumId)).toEqual(['album-1', 'album-2']);
  });

  it('creates a separate album when only the release-group MBID conflicts (#276)', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          {
            filePath: '/data/media/music/Weezer/Weezer/01 - Track.flac',
            episodeNumber: 1,
            providerIds: { MusicBrainzReleaseGroupId: 'rg-2001' },
          },
          { title: 'Track', year: null },
        ),
      ],
    });
    store.state.artists.push({ id: 'artist-1', name: 'Weezer', artistMbid: null });
    store.state.albums.push({
      id: 'album-1994',
      artistId: 'artist-1',
      title: 'Weezer',
      year: null,
      releaseGroupId: 'rg-1994',
    });
    const summary = await runMusicImport(store);

    expect(summary.albumsCreated).toBe(1);
    expect(summary.albumsMatched).toBe(0);
    expect(store.state.albums).toHaveLength(2);
    expect(store.state.writes[0]?.albumId).toBe('album-1');
  });
});

describe('runMusicImport — same album despite a conflict (#276)', () => {
  const track = (
    folder: string,
    number: number,
    year: number | null,
    providerIds: Record<string, unknown> = {},
  ) =>
    item(
      `${folder}#${number}`,
      {
        filePath: `/data/media/music/Artist/${folder}/0${number} - Song.flac`,
        episodeNumber: number,
        providerIds,
      },
      { year },
    );
  const tracked = (album: Partial<FakeAlbum> = {}): Partial<FakeState> => ({
    artists: [{ id: 'artist-1', name: 'Artist', artistMbid: null }],
    albums: [
      { id: 'album-old', artistId: 'artist-1', title: 'Hits', year: null, releaseGroupId: null, ...album },
    ],
  });

  it('keeps a compilation whose tracks carry different years on one album', async () => {
    const store = fakeStore({
      items: [track('Hits', 1, 1990), track('Hits', 2, 1991), track('Hits', 3, 1992)],
    });
    const summary = await runMusicImport(store);

    expect(summary.albumsCreated).toBe(1);
    expect(summary.unparsed).toEqual([]);
    expect(store.state.writes.map((write) => write.albumId)).toEqual(['album-1', 'album-1', 'album-1']);

    const again = await runMusicImport(store);
    expect(again.albumsCreated).toBe(0);
    expect(again.staleTracksRemoved).toBe(0);
  });

  it('keeps two same-titled compilations apart by their folder years', async () => {
    const store = fakeStore({
      items: [
        track('Hits (1992)', 1, 1990),
        track('Hits (1992)', 2, 1991),
        track('Hits (2005)', 1, 2003),
        track('Hits (2005)', 2, 2004),
      ],
    });
    const summary = await runMusicImport(store);

    expect(summary.unparsed).toEqual([]);
    expect(store.state.writes.map((write) => write.albumId)).toEqual([
      'album-1', 'album-1', 'album-2', 'album-2',
    ]);
  });

  it('keeps the discs of a compilation on one album when their track years differ', async () => {
    const store = fakeStore({
      items: [track('Hits/CD1', 1, 1990), track('Hits/CD2', 1, 1991)],
    });
    const summary = await runMusicImport(store);

    expect(summary.unparsed).toEqual([]);
    expect(summary.albumsCreated).toBe(1);
    expect(store.state.writes.map((write) => [write.albumId, write.discNumber])).toEqual([
      ['album-1', 1],
      ['album-1', 2],
    ]);
  });

  it('fills a wanted album with a reissue placed in its folder', async () => {
    const store = fakeStore({
      items: [track('Hits (1973)', 1, 1990), track('Hits (1973)', 2, 1990)],
      ...tracked({ year: 1973 }),
    });
    const summary = await runMusicImport(store);

    expect(summary.albumsCreated).toBe(0);
    expect(store.state.writes.map((write) => write.albumId)).toEqual(['album-old', 'album-old']);
  });

  it('fills a wanted album with a reissue when another edition is tracked too', async () => {
    const state = tracked({ year: 1973 });
    state.albums?.push({
      id: 'album-1990', artistId: 'artist-1', title: 'Hits', year: 1990, releaseGroupId: null,
    });
    const store = fakeStore({ items: [track('Hits (1973)', 1, 1990)], ...state });
    await runMusicImport(store);

    expect(store.state.writes[0]?.albumId).toBe('album-old');
  });

  it('keeps an album whose year was corrected when its folder is already linked', async () => {
    const store = fakeStore({
      items: [track('Hits', 1, 1995)],
      containers: [containerRow('c-1', 'musicalbum', '/data/media/music/Artist/Hits')],
      albumLinks: [{ albumId: 'album-old', mediaItemId: 'c-1' }],
      ...tracked({ year: 1994 }),
    });
    const summary = await runMusicImport(store);

    expect(summary.albumsCreated).toBe(0);
    expect(store.state.writes[0]?.albumId).toBe('album-old');
  });

  it('does not compare a release MBID with a release-group MBID', async () => {
    const store = fakeStore({
      items: [track('Hits', 1, null, { MusicBrainzAlbumId: 'release-1' })],
      ...tracked({ releaseGroupId: 'group-1' }),
    });
    const summary = await runMusicImport(store);

    expect(summary.albumsCreated).toBe(0);
    expect(store.state.writes[0]?.albumId).toBe('album-old');
  });

  it('accepts a row that holds the release MBID the item also reports', async () => {
    const store = fakeStore({
      items: [
        track('Hits', 1, null, { MusicBrainzAlbumId: 'release-1' }),
        track('Hits', 2, null, {
          MusicBrainzAlbumId: 'release-1',
          MusicBrainzReleaseGroupId: 'group-1',
        }),
      ],
    });
    const summary = await runMusicImport(store);

    expect(summary.albumsCreated).toBe(1);
  });

  it('sees a release group backfilled earlier in the same run', async () => {
    const store = fakeStore({
      items: [
        track('Hits', 1, null),
        track('Other/Artist/Hits', 1, null, { MusicBrainzReleaseGroupId: 'group-2' }),
      ],
      containers: [
        containerRow('c-1', 'musicalbum', '/data/media/music/Artist/Hits', {
          MusicBrainzReleaseGroup: 'group-1',
        }),
      ],
      ...tracked(),
    });
    const summary = await runMusicImport(store);

    expect(summary.albumsMbidBackfilled).toBe(1);
    expect(summary.albumsCreated).toBe(1);
    expect(store.state.writes.map((write) => write.albumId)).toEqual(['album-old', 'album-1']);
  });
});

describe('runMusicImport — reason codes', () => {
  it('reports items without a file path as no_file', async () => {
    const store = fakeStore({
      items: [item('mi-1', null), item('mi-2', { episodeNumber: 1 })],
    });
    const summary = await runMusicImport(store);

    expect(summary.unparsed).toEqual([
      { itemId: 'mi-1', reason: 'no_file' },
      { itemId: 'mi-2', reason: 'no_file' },
    ]);
    expect(store.state.artists).toEqual([]);
    expect(store.state.albums).toEqual([]);
    expect(store.state.writes).toEqual([]);
  });

  it('reports an item with no recoverable track number as no_track_number', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/media/music/Artist/Album (2001)/Song.mp3' }, { title: 'Song' })],
    });
    const summary = await runMusicImport(store);

    expect(summary.unparsed).toEqual([{ itemId: 'mi-1', reason: 'no_track_number' }]);
    expect(store.state.artists).toEqual([]);
    expect(store.state.writes).toEqual([]);
  });

  it('takes a two-digit "NN Title" position only from a numbered folder', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/media/music/Artist/Album/09 Nine.mp3' }, { title: 'Nine' }),
        item('mi-2', { filePath: '/data/media/music/Artist/Album/10 Ten.mp3' }, { title: 'Ten' }),
        item('mi-3', { filePath: '/data/media/music/Artist/Hits/99 Problems.mp3' }, { title: '99 Problems' }),
      ],
    });
    const summary = await runMusicImport(store);

    expect(store.state.writes.map((write) => write.trackNumber)).toEqual([9, 10]);
    expect(summary.unparsed).toEqual([{ itemId: 'mi-3', reason: 'no_track_number' }]);
  });

  it('writes disc folders to their own disc, unless the server reports one', async () => {
    const path = (name: string) => ({
      filePath: `/data/media/music/Pink Floyd/The Wall (1979)/${name}.flac`,
    });
    const store = fakeStore({
      items: [
        item('mi-1', path('CD1/01 - In the Flesh'), { title: 'In the Flesh' }),
        item('mi-2', path('CD2/01 - Hey You'), { title: 'Hey You' }),
        item('mi-3', { ...path('CD2/02 - Vera'), seasonNumber: 3 }, { title: 'Vera' }),
      ],
    });
    await runMusicImport(store);

    expect(store.state.artists.map((artist) => artist.name)).toEqual(['Pink Floyd']);
    expect(store.state.albums.map((album) => album.title)).toEqual(['The Wall']);
    expect(
      store.state.tracks.map((track) => [track.discNumber, track.trackNumber, track.title]),
    ).toEqual([
      [1, 1, 'In the Flesh'],
      [2, 1, 'Hey You'],
      [3, 2, 'Vera'],
    ]);
  });

  it('never takes the library folder for the artist of an album named "CD1"', async () => {
    const store = fakeStore({
      items: [
        item(
          'mi-1',
          { filePath: '/data/media/music/Pink Floyd/CD1/01 - Time.flac' },
          { title: 'Time', libraryRoots: ['/data/media/music'] },
        ),
      ],
    });
    await runMusicImport(store);

    expect(store.state.artists.map((artist) => artist.name)).toEqual(['Pink Floyd']);
    expect(store.state.albums.map((album) => album.title)).toEqual(['CD1']);
  });

  it('keeps the artist folder when the album folder contains " - "', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/media/music/Radiohead/1997 - OK Computer/03 - Airbag.mp3' }),
      ],
    });
    await runMusicImport(store);

    expect(store.state.artists.map((artist) => artist.name)).toEqual(['Radiohead']);
    expect(store.state.albums.map((album) => album.title)).toEqual(['1997 - OK Computer']);
  });

  it('reports an item with no recoverable artist as no_artist', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/library/01 - Song.mp3' }, { title: 'Song' })],
    });
    const summary = await runMusicImport(store);

    expect(summary.unparsed).toEqual([{ itemId: 'mi-1', reason: 'no_artist' }]);
    expect(store.state.artists).toEqual([]);
  });

  it('reports an item with a resolved artist but no recoverable album as no_album', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/library/01 - Song.mp3',
          providerIds: { MusicBrainzAlbumArtistId: 'mbid-artist-1' },
        }, { title: 'Song' }),
      ],
    });
    store.state.artists.push({ id: 'artist-9', name: 'Artist', artistMbid: 'mbid-artist-1' });
    const summary = await runMusicImport(store);

    expect(summary.unparsed).toEqual([{ itemId: 'mi-1', reason: 'no_album' }]);
    expect(store.state.albums).toEqual([]);
    expect(store.state.writes).toEqual([]);
  });
});

describe('runMusicImport — durations and summary', () => {
  it('maps runTicks to milliseconds and stays null on anything else', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/media/music/Artist/Album/01 - A.mp3', runTicks: 203_000_000 }),
        item('mi-2', { filePath: '/data/media/music/Artist/Album/02 - B.mp3', runTicks: -5 }),
        item('mi-3', { filePath: '/data/media/music/Artist/Album/03 - C.mp3' }),
      ],
    });
    await runMusicImport(store);

    expect(store.state.writes.map((write) => write.durationMs)).toEqual([20_300, null, null]);
  });

  it('drops a runtime too large for the integer column', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/Artist/Album/01 - A.mp3',
          runTicks: 21_474_836_470_000,
        }),
        item('mi-2', {
          filePath: '/data/media/music/Artist/Album/02 - B.mp3',
          runTicks: 30_000_000_000_000,
        }),
      ],
    });
    await runMusicImport(store);

    expect(store.state.writes.map((write) => write.durationMs)).toEqual([2_147_483_647, null]);
  });

  it('reports a null success rate when nothing was scanned', async () => {
    const summary = await runMusicImport(fakeStore());

    expect(summary).toEqual({
      itemsScanned: 0,
      artistsCreated: 0,
      artistsMatched: 0,
      albumsCreated: 0,
      albumsMatched: 0,
      artistsLinked: 0,
      albumsLinked: 0,
      artistsMbidBackfilled: 0,
      albumsMbidBackfilled: 0,
      tracksWritten: 0,
      tracksGraded: 0,
      staleTracksRemoved: 0,
      albumsPruned: 0,
      albumsYearFromPath: 0,
      unparsed: [],
      parseSuccessRate: null,
    });
  });

  it('rounds the parse success rate', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/media/music/Artist/Album/01 - A.mp3', episodeNumber: 1 }),
        item('mi-2', null),
      ],
    });
    const summary = await runMusicImport(store);

    expect(summary.parseSuccessRate).toBe(0.5);
  });
});

describe('runMusicImport — quality (issue #41)', () => {
  it('grades tracks from the file extension', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/media/music/Artist/Album/01 - Song.flac', episodeNumber: 1 }),
      ],
    });
    const summary = await runMusicImport(store);

    expect(store.state.writes[0]?.quality).toEqual({
      format: 'flac',
      bitrateKbps: null,
      gradedFrom: 'filename',
    });
    expect(summary.tracksGraded).toBe(1);
  });

  it('records an explicit bitrate token in the grade', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/media/music/Artist/Album/01 - Song 320kbps.mp3', episodeNumber: 1 }),
      ],
    });
    await runMusicImport(store);

    expect(store.state.writes[0]?.quality).toEqual({
      format: 'mp3',
      bitrateKbps: 320,
      gradedFrom: 'filename',
    });
  });

  it('never guesses quality for unknown extensions — the item is still attributed', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/media/music/Artist/Album/01 - Song.xyz', episodeNumber: 1 }),
      ],
    });
    const summary = await runMusicImport(store);

    expect(store.state.writes[0]?.quality).toBeNull();
    expect(summary.tracksGraded).toBe(0);
    expect(summary.tracksWritten).toBe(1);
    expect(summary.parseSuccessRate).toBe(1);
  });
});

describe('longestPathContainer (issue #172)', () => {
  const containers = [
    { id: 'c-artist', filePath: '/music/AFI' },
    { id: 'c-album', filePath: '/music/AFI/The Blood Album (2017)' },
  ];

  it('picks the deepest folder prefix, never a shallower one', () => {
    const track = '/music/AFI/The Blood Album (2017)/01 - Song.flac';
    expect(longestPathContainer(track, containers)?.id).toBe('c-album');
    expect(longestPathContainer('/music/AFI/extra/01.mp3', containers)?.id).toBe('c-artist');
  });

  it('requires a separator at the boundary — a sibling folder never claims a track', () => {
    expect(
      longestPathContainer('/music/AFI Discography/01 - Song.mp3', [
        { id: 'c-artist', filePath: '/music/AFI' },
      ]),
    ).toBeNull();
  });

  it('treats backslash as a separator and skips pathless containers', () => {
    expect(
      longestPathContainer('C:\\music\\AFI\\Album\\01.mp3', [
        { id: 'c-none', filePath: null },
        { id: 'c-album', filePath: 'C:\\music\\AFI\\Album' },
      ])?.id,
    ).toBe('c-album');
  });

  it('breaks equal-length path ties by the smallest id — deterministic, never a coin flip', () => {
    const tie = [
      { id: 'b-second', filePath: '/music/shared' },
      { id: 'a-first', filePath: '/music/shared' },
    ];
    expect(longestPathContainer('/music/shared/01.mp3', tie)?.id).toBe('a-first');
  });
});

describe('runMusicImport — container linking (issue #172)', () => {
  it('links artists and albums to the deepest folder-prefix container', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/AFI/AFI (The Blood Album) (2017)/01 - Dark Snow.flac',
          episodeNumber: 1,
        }),
      ],
      containers: [
        containerRow('ci-artist', 'musicartist', '/data/media/music/AFI'),
        containerRow('ci-album', 'musicalbum', '/data/media/music/AFI/AFI (The Blood Album) (2017)'),
      ],
    });
    const summary = await runMusicImport(store);

    expect(store.state.artistLinks).toEqual([{ artistId: 'artist-1', mediaItemId: 'ci-artist' }]);
    expect(store.state.albumLinks).toEqual([
      { albumId: 'album-1', mediaItemId: 'ci-album' },
    ]);
    expect(summary.artistsLinked).toBe(1);
    expect(summary.albumsLinked).toBe(1);
  });

  it('links the artist even when no album container exists for the folder', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/media/music/AFI/Singles/01 - Song.mp3', episodeNumber: 1 }),
      ],
      containers: [containerRow('ci-artist', 'musicartist', '/data/media/music/AFI')],
    });
    const summary = await runMusicImport(store);

    expect(store.state.artistLinks).toEqual([{ artistId: 'artist-1', mediaItemId: 'ci-artist' }]);
    expect(store.state.albumLinks).toEqual([]);
    expect(summary.albumsLinked).toBe(0);
  });

  it('attempts each row link once per run and counts only links this run wrote', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/data/media/music/AFI/Album (2017)/01 - A.mp3', episodeNumber: 1 }),
        item('mi-2', { filePath: '/data/media/music/AFI/Album (2017)/02 - B.mp3', episodeNumber: 2 }),
      ],
      containers: [
        containerRow('ci-artist', 'musicartist', '/data/media/music/AFI'),
        containerRow('ci-album', 'musicalbum', '/data/media/music/AFI/Album (2017)'),
      ],
    });
    const first = await runMusicImport(store);
    expect(first.artistsLinked).toBe(1);
    expect(first.albumsLinked).toBe(1);
    expect(store.linkAlbumMediaItem).toHaveBeenCalledTimes(1);

    // A re-import against the same state: the set-when-null store refuses,
    // so the counters stay zero.
    const second = await runMusicImport(store);
    expect(second.artistsLinked).toBe(0);
    expect(second.albumsLinked).toBe(0);
    expect(store.state.artistLinks).toHaveLength(1);
    expect(store.state.albumLinks).toHaveLength(1);
  });

  it('never calls the link methods when no containers are synced', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/media/music/AFI/Album/01 - A.mp3', episodeNumber: 1 })],
    });
    const summary = await runMusicImport(store);

    expect(store.linkArtistMediaItem).not.toHaveBeenCalled();
    expect(store.linkAlbumMediaItem).not.toHaveBeenCalled();
    expect(summary.artistsLinked).toBe(0);
    expect(summary.albumsLinked).toBe(0);
  });
});

describe('runMusicImport — MBID backfill from container provider ids (issue #173)', () => {
  it('backfills artist and album MBIDs from the containers the link pass finds', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/AFI/AFI (The Blood Album) (2017)/01 - Dark Snow.flac',
          episodeNumber: 1,
        }),
      ],
      containers: [
        containerRow('ci-artist', 'musicartist', '/data/media/music/AFI', {
          MusicBrainzArtist: 'mbid-afi',
          AudioDbArtist: '113116',
        }),
        containerRow('ci-album', 'musicalbum', '/data/media/music/AFI/AFI (The Blood Album) (2017)', {
          MusicBrainzReleaseGroup: 'mbid-rg-1',
          MusicBrainzAlbum: 'mbid-release-1',
          AudioDbAlbum: '2276431',
        }),
      ],
    });
    const summary = await runMusicImport(store);

    // Only the release-group key lands in release_group_id — MusicBrainzAlbum
    // is a different MBID entity, and the AudioDb ids have no column.
    expect(store.state.artistMbidBackfills).toEqual([
      { artistId: 'artist-1', artistMbid: 'mbid-afi' },
    ]);
    expect(store.state.albumMbidBackfills).toEqual([
      { albumId: 'album-1', releaseGroupId: 'mbid-rg-1' },
    ]);
    expect(store.state.artists[0]?.artistMbid).toBe('mbid-afi');
    expect(store.state.albums[0]?.releaseGroupId).toBe('mbid-rg-1');
    expect(summary.artistsMbidBackfilled).toBe(1);
    expect(summary.albumsMbidBackfilled).toBe(1);
  });

  it('backfills rows #172 already linked — the backfill never waits on a link write', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/AFI/Album (2009)/01 - A.mp3',
          episodeNumber: 1,
        }),
      ],
      containers: [
        containerRow('ci-artist', 'musicartist', '/data/media/music/AFI', {
          MusicBrainzArtist: 'mbid-afi',
        }),
        containerRow('ci-album', 'musicalbum', '/data/media/music/AFI/Album (2009)', {
          MusicBrainzReleaseGroup: 'mbid-rg-1',
        }),
      ],
      artists: [{ id: 'artist-1', name: 'AFI', artistMbid: null }],
      albums: [
        { id: 'album-1', artistId: 'artist-1', title: 'Album', year: null, releaseGroupId: null },
      ],
      artistLinks: [{ artistId: 'artist-1', mediaItemId: 'ci-artist' }],
      albumLinks: [{ albumId: 'album-1', mediaItemId: 'ci-album' }],
    });
    const summary = await runMusicImport(store);

    expect(summary.artistsLinked).toBe(0);
    expect(summary.albumsLinked).toBe(0);
    expect(summary.artistsMbidBackfilled).toBe(1);
    expect(summary.albumsMbidBackfilled).toBe(1);
    expect(store.state.artists[0]?.artistMbid).toBe('mbid-afi');
    expect(store.state.albums[0]?.releaseGroupId).toBe('mbid-rg-1');
  });

  it('never overwrites an MBID the row already carries', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/AFI/Album (2009)/01 - A.mp3',
          episodeNumber: 1,
        }),
      ],
      containers: [
        containerRow('ci-artist', 'musicartist', '/data/media/music/AFI', {
          MusicBrainzArtist: 'mbid-other',
        }),
        containerRow('ci-album', 'musicalbum', '/data/media/music/AFI/Album (2009)', {
          MusicBrainzReleaseGroup: 'mbid-rg-other',
        }),
      ],
      artists: [{ id: 'artist-1', name: 'AFI', artistMbid: 'mbid-confirmed' }],
      albums: [
        {
          id: 'album-1',
          artistId: 'artist-1',
          title: 'Album',
          year: null,
          releaseGroupId: 'mbid-rg-confirmed',
        },
      ],
    });
    const summary = await runMusicImport(store);

    expect(summary.artistsMbidBackfilled).toBe(0);
    expect(summary.albumsMbidBackfilled).toBe(0);
    expect(store.state.artists[0]?.artistMbid).toBe('mbid-confirmed');
    expect(store.state.albums[0]?.releaseGroupId).toBe('mbid-rg-confirmed');
    expect(store.state.artistMbidBackfills).toEqual([]);
    expect(store.state.albumMbidBackfills).toEqual([]);
  });

  it('skips an artist MBID another row already holds — the unique index stays intact', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/AFI/Album (2009)/01 - A.mp3',
          episodeNumber: 1,
        }),
      ],
      containers: [
        containerRow('ci-artist', 'musicartist', '/data/media/music/AFI', {
          MusicBrainzArtist: 'mbid-shared',
        }),
      ],
      artists: [{ id: 'artist-9', name: 'Other Band', artistMbid: 'mbid-shared' }],
    });
    const summary = await runMusicImport(store);

    // 'AFI' is a new row; writing the id artist-9 already holds would
    // violate music_artists.artist_mbid's unique index — the backfill
    // skips it instead of crashing the run.
    expect(store.backfillArtistMbid).not.toHaveBeenCalled();
    expect(summary.artistsMbidBackfilled).toBe(0);
    expect(store.state.artists.find((artist) => artist.id === 'artist-1')?.artistMbid).toBeNull();
  });

  it('writes nothing when the containers carry no mappable provider ids', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/AFI/Crash Love (2009)/01 - A.mp3',
          episodeNumber: 1,
        }),
      ],
      containers: [
        // Mirrors the live test stack: an id-less album container and an
        // artist container whose only ids are AudioDb (no column for those).
        containerRow('ci-artist', 'musicartist', '/data/media/music/AFI', {
          AudioDbArtist: '113116',
        }),
        containerRow('ci-album', 'musicalbum', '/data/media/music/AFI/Crash Love (2009)', {}),
      ],
    });
    const summary = await runMusicImport(store);

    expect(store.backfillArtistMbid).not.toHaveBeenCalled();
    expect(store.backfillAlbumReleaseGroupId).not.toHaveBeenCalled();
    expect(summary.artistsMbidBackfilled).toBe(0);
    expect(summary.albumsMbidBackfilled).toBe(0);
    expect(store.state.albums[0]?.releaseGroupId).toBeNull();
  });

  it('attempts each row backfill once per run no matter how many tracks map to it', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/AFI/Album (2009)/01 - A.mp3',
          episodeNumber: 1,
        }),
        item('mi-2', {
          filePath: '/data/media/music/AFI/Album (2009)/02 - B.mp3',
          episodeNumber: 2,
        }),
      ],
      containers: [
        containerRow('ci-artist', 'musicartist', '/data/media/music/AFI', {
          MusicBrainzArtist: 'mbid-afi',
        }),
        containerRow('ci-album', 'musicalbum', '/data/media/music/AFI/Album (2009)', {
          MusicBrainzReleaseGroup: 'mbid-rg-1',
        }),
      ],
    });
    const summary = await runMusicImport(store);

    expect(store.backfillArtistMbid).toHaveBeenCalledTimes(1);
    expect(store.backfillAlbumReleaseGroupId).toHaveBeenCalledTimes(1);
    expect(summary.artistsMbidBackfilled).toBe(1);
    expect(summary.albumsMbidBackfilled).toBe(1);
  });
});

describe('runMusicImport — stale-track reconciliation (#293)', () => {
  it('removes the stale row a renumber left behind', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/The Beatles - Please Please Me - 07 - Love Me Do.mp3',
          episodeNumber: 7,
        }, { title: 'Love Me Do' }),
      ],
      artists: [{ id: 'artist-1', name: 'The Beatles', artistMbid: null }],
      albums: [
        { id: 'album-1', artistId: 'artist-1', title: 'Please Please Me', year: null, releaseGroupId: null },
      ],
      // The row from a previous sync, at the track's OLD position.
      tracks: [
        {
          albumId: 'album-1',
          discNumber: 1,
          trackNumber: 5,
          title: 'Love Me Do',
          durationMs: null,
          quality: null,
          mediaItemId: 'mi-1',
          filePath: '/data/media/music/The Beatles - Please Please Me - 05 - Love Me Do.mp3',
        },
      ],
    });
    const summary = await runMusicImport(store);

    expect(summary.staleTracksRemoved).toBe(1);
    expect(summary.tracksWritten).toBe(1);
    // One row only: the new tuple; the stale (album-1, 1, 5) row is gone.
    expect(store.state.tracks).toHaveLength(1);
    expect(store.state.tracks[0]?.trackNumber).toBe(7);
    expect(store.state.tracks[0]?.mediaItemId).toBe('mi-1');
  });

  it('removes the stale row a move to another album left behind', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/The Beatles - Revolver - 01 - Taxman.mp3',
          episodeNumber: 1,
        }, { title: 'Taxman' }),
      ],
      artists: [{ id: 'artist-1', name: 'The Beatles', artistMbid: null }],
      albums: [
        // The album the item used to resolve to. A distinct id so the album
        // this run creates can't collide with the fake's id counter (which
        // always starts the first created album at album-1).
        { id: 'album-seed', artistId: 'artist-1', title: 'Please Please Me', year: null, releaseGroupId: null },
      ],
      // The item's row under the album it used to resolve to.
      tracks: [
        {
          albumId: 'album-seed',
          discNumber: 1,
          trackNumber: 1,
          title: 'Taxman',
          durationMs: null,
          quality: null,
          mediaItemId: 'mi-1',
          filePath: '/data/media/music/The Beatles - Please Please Me - 01 - Taxman.mp3',
        },
      ],
    });
    const summary = await runMusicImport(store);

    // The path now parses to a different album → a new album is created and
    // the track upserts under it; the old row is stale and goes.
    expect(summary.albumsCreated).toBe(1);
    expect(summary.staleTracksRemoved).toBe(1);
    // The emptied album goes too: with no tracks the wanted sweep would
    // download it again.
    expect(summary.albumsPruned).toBe(1);
    expect(store.state.albums.map((album) => album.title)).toEqual(['Revolver']);
    expect(store.state.tracks).toHaveLength(1);
    // The surviving row hangs off the newly created album, not the old one.
    const newAlbum = store.state.albums.find((album) => album.title === 'Revolver');
    expect(store.state.tracks[0]?.albumId).toBe(newAlbum?.id);
    expect(store.state.tracks[0]?.mediaItemId).toBe('mi-1');
  });

  it('keeps the old album while another track still carries it', async () => {
    const track = (trackNumber: number, title: string, mediaItemId: string): FakeTrack => ({
      albumId: 'album-seed',
      discNumber: 1,
      trackNumber,
      title,
      durationMs: null,
      quality: null,
      mediaItemId,
      filePath: `/data/media/music/The Beatles - Please Please Me - 0${trackNumber} - ${title}.mp3`,
    });
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/The Beatles - Revolver - 01 - Taxman.mp3',
          episodeNumber: 1,
        }, { title: 'Taxman' }),
      ],
      artists: [{ id: 'artist-1', name: 'The Beatles', artistMbid: null }],
      albums: [
        { id: 'album-seed', artistId: 'artist-1', title: 'Please Please Me', year: null, releaseGroupId: null },
      ],
      tracks: [track(1, 'Taxman', 'mi-1'), track(2, 'Misery', 'mi-2')],
    });
    const summary = await runMusicImport(store);

    expect(summary.staleTracksRemoved).toBe(1);
    expect(summary.albumsPruned).toBe(0);
    expect(store.state.albums.map((album) => album.title)).toEqual(['Please Please Me', 'Revolver']);
  });

  it('converges on one row per file across repeated imports', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/media/music/The Beatles - Please Please Me - 01 - Love Me Do.mp3',
          episodeNumber: 1,
        }, { title: 'Love Me Do' }),
      ],
    });
    const first = await runMusicImport(store);
    expect(first.staleTracksRemoved).toBe(0);
    expect(store.state.tracks).toHaveLength(1);

    // Re-import the same item: the tuple-keyed upsert refreshes the row in
    // place and nothing is stale — one file owns one row.
    const second = await runMusicImport(store);
    expect(second.staleTracksRemoved).toBe(0);
    expect(store.state.tracks).toHaveLength(1);
    expect(store.state.tracks[0]?.trackNumber).toBe(1);
  });
});