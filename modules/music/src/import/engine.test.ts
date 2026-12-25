import { describe, expect, it, vi } from 'vitest';
import type { MusicFileQuality } from '@mediarr/shared';
import { longestPathContainer, runMusicImport } from './engine.js';
import type {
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

interface FakeState {
  items: MusicImportItemRow[];
  artists: FakeArtist[];
  albums: FakeAlbum[];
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
      return match ? { id: match.id, artistId: match.artistId, title: match.title, year: match.year } : null;
    }),
    findAlbumsByTitle: vi.fn(async (artistId: string, title: string) =>
      full.albums
        .filter((album) => album.artistId === artistId && album.title === title)
        .map((album) => ({ id: album.id, artistId: album.artistId, title: album.title, year: album.year })),
    ),
    createAlbum: vi.fn(
      async (row: { artistId: string; title: string; year: number | null; releaseGroupId: string | null }) => {
        const created = { id: `album-${nextAlbumId++}`, ...row };
        full.albums.push(created);
        return { id: created.id, artistId: created.artistId, title: created.title, year: created.year };
      },
    ),
    upsertTrack: vi.fn(async (write: FakeState['writes'][number]) => {
      full.writes.push(write);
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