import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type {
  BookGrabRequest,
  DownloadAcquisitionDefaults,
  DownloadClientDto,
  MovieGrabRequest,
  MusicGrabRequest,
  TorrentAddRequest,
  TvGrabRequest,
} from '@mediarr/shared';
import { DownloadClientError } from '../download-clients/service.js';
import type { RootFolderRow } from '../root-folders/store.js';
import type { DownloadGrabNewRow, DownloadGrabStore, GrabVerdict } from './store.js';
import type { GrabModule } from './service.js';
import {
  createGrabService,
  GrabError,
  isGrabbableLink,
  torrentIdFromMagnet,
} from './service.js';

/**
 * The grab service (#29, movie scope #145, music scope #161, book scope
 * #176) against fakes — no Postgres, no download clients. The link rules,
 * the magnet-hash parsing, the client/category resolution (#33 defaults),
 * the root-folder override validation, the seed-limit pass-through (#33's
 * apply-at-grab half), the torrentId fallback for clients that report no
 * identity at add time (qBittorrent), and the per-module scope-column
 * parameterization (#145 movies, #161 music, #176 books).
 */

const HASH = 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12';
const MAGNET = `magnet:?xt=urn:btih:${HASH}&tr=http://tracker.example/announce`;
const SERIES_ID = '11111111-1111-4111-8111-111111111111';
const MOVIE_ID = '22222222-2222-4222-8222-222222222222';
const ALBUM_ID = '33333333-3333-4333-8333-333333333333';
const BOOK_ID = '44444444-4444-4444-8444-444444444444';

function clientDto(overrides: Partial<DownloadClientDto> = {}): DownloadClientDto {
  return {
    id: 'c1',
    name: 'Home Transmission',
    type: 'transmission',
    url: 'http://localhost:9091',
    username: null,
    createdAt: '2026-12-18T00:00:00.000Z',
    health: null,
    seedRatioLimit: null,
    seedLimitMinutes: null,
    remotePathMappings: [],
    ...overrides,
  };
}

function grabRequest(overrides: Partial<TvGrabRequest> = {}): TvGrabRequest {
  return {
    title: 'Show.S01E02.1080p.WEB-DL',
    downloadUrl: MAGNET,
    seriesId: SERIES_ID,
    ...overrides,
  };
}

function movieGrabRequest(overrides: Partial<MovieGrabRequest> = {}): MovieGrabRequest {
  return {
    title: 'Ocean\'s.Eleven.2001.1080p.BluRay',
    downloadUrl: MAGNET,
    movieId: MOVIE_ID,
    ...overrides,
  };
}

function musicGrabRequest(overrides: Partial<MusicGrabRequest> = {}): MusicGrabRequest {
  return {
    title: 'Radiohead - Ok Computer (1997) [FLAC]',
    downloadUrl: MAGNET,
    albumId: ALBUM_ID,
    ...overrides,
  };
}

function bookGrabRequest(overrides: Partial<BookGrabRequest> = {}): BookGrabRequest {
  return {
    title: 'Andy Weir - The Martian (2011) [EPUB]',
    downloadUrl: MAGNET,
    bookId: BOOK_ID,
    ...overrides,
  };
}

interface FakeGrabStore {
  store: DownloadGrabStore;
  inserts: Array<{ row: DownloadGrabNewRow; episodeIds: string[] }>;
  listCalls: Array<{ seriesId: string; limit: number }>;
  listMovieCalls: Array<{ movieId: string; limit: number }>;
  listAlbumCalls: Array<{ albumId: string; limit: number }>;
  listBookCalls: Array<{ bookId: string; limit: number }>;
}

function createFakeGrabStore(): FakeGrabStore {
  const inserts: FakeGrabStore['inserts'] = [];
  const listCalls: FakeGrabStore['listCalls'] = [];
  const listMovieCalls: FakeGrabStore['listMovieCalls'] = [];
  const listAlbumCalls: FakeGrabStore['listAlbumCalls'] = [];
  const listBookCalls: FakeGrabStore['listBookCalls'] = [];
  const store: DownloadGrabStore = {
    async insert(row, episodeIds) {
      inserts.push({ row, episodeIds });
      return {
        ...row,
        id: `grab-${inserts.length}`,
        createdAt: new Date('2026-12-18T00:00:00Z'),
      };
    },
    async listBySeries(seriesId, limit) {
      listCalls.push({ seriesId, limit });
      return [];
    },
    async listByMovie(movieId, limit) {
      listMovieCalls.push({ movieId, limit });
      return [];
    },
    async listByAlbum(albumId, limit) {
      listAlbumCalls.push({ albumId, limit });
      return [];
    },
    async listByBook(bookId, limit) {
      listBookCalls.push({ bookId, limit });
      return [];
    },
    async findByTorrent() {
      return null;
    },
    async findAlbumScope() {
      return null;
    },
    async findBookScope() {
      return null;
    },
    async stampStatusByTorrent() {
      return 0;
    },
    async setTorrentId() {},
    async grabsWithFiledItem() {
      return new Set<string>();
    },
    async listSent() {
      return [];
    },
    async expireSentGrabs() {
      return 0;
    },
    async grabsByGuids() {
      return new Map<string, GrabVerdict>();
    },
    async inFlightEpisodeIds() {
      return new Set<string>();
    },
    async inFlightMovieIds() {
      return new Set<string>();
    },
    async inFlightAlbumIds() {
      return new Set<string>();
    },
    async inFlightBookIds() {
      return new Set<string>();
    },
    async recentlyImportedEpisodeIds() {
      return new Set<string>();
    },
    async recentlyImportedMovieIds() {
      return new Set<string>();
    },
    async recentlyImportedAlbumIds() {
      return new Set<string>();
    },
    async recentlyImportedBookIds() {
      return new Set<string>();
    },
  };
  return { store, inserts, listCalls, listMovieCalls, listAlbumCalls, listBookCalls };
}

interface ServiceHarnessOptions {
  moduleId?: GrabModule;
  clients?: DownloadClientDto[];
  addResult?: { id: string | null; name: string | null; duplicate: boolean };
  addError?: Error;
  defaults?: Partial<DownloadAcquisitionDefaults>;
  rootFolders?: RootFolderRow[];
  scopeExists?: boolean;
}

function createHarness(options: ServiceHarnessOptions = {}) {
  const grabStore = createFakeGrabStore();
  const addCalls: Array<{ clientId: string; request: TorrentAddRequest }> = [];
  const defaults: DownloadAcquisitionDefaults = {
    defaultClients: { tv: 'c1', movies: null, music: null, books: null },
    categories: { tv: 'tv', movies: 'movies', music: 'music', books: 'books' },
    ...options.defaults,
  };
  const rootFolders = new Map(
    (options.rootFolders ?? []).map((row) => [row.id, row] as const),
  );
  const service = createGrabService({
    moduleId: options.moduleId ?? 'tv',
    grabStore: grabStore.store,
    clientService: {
      async list() {
        return options.clients ?? [clientDto()];
      },
      async addTorrent(clientId, request) {
        addCalls.push({ clientId, request });
        if (options.addError) {
          throw options.addError;
        }
        return (
          options.addResult ?? { id: `added-${HASH}`, name: 'Release', duplicate: false }
        );
      },
    },
    defaultsStore: {
      async getDefaults() {
        return defaults;
      },
    },
    rootFolderStore: {
      async getById(id) {
        return rootFolders.get(id) ?? null;
      },
    },
    scopeExists: async () => options.scopeExists ?? true,
  });
  return { service, grabStore, addCalls };
}

async function grabErrorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'no-error';
  } catch (error) {
    if (error instanceof GrabError) {
      return `${error.status}:${error.code}`;
    }
    throw error;
  }
}

describe('isGrabbableLink', () => {
  it('accepts magnets and http(s) .torrent URLs', () => {
    expect(isGrabbableLink(MAGNET)).toBe(true);
    expect(isGrabbableLink('magnet:?xt=urn:btih:abc')).toBe(true);
    expect(isGrabbableLink('http://indexer.example.org/file.torrent')).toBe(true);
    expect(isGrabbableLink('https://indexer.example.org/dl.php?id=1&file=f.torrent')).toBe(true);
    // The Jackett shape M4's fixtures carry: the filename rides the query.
    expect(
      isGrabbableLink('http://127.0.0.1:9117/dl/torrent?file=abbott.s01e02.torrent'),
    ).toBe(true);
  });

  it('rejects bare magnets, NZB links, comments pages and other schemes', () => {
    expect(isGrabbableLink('magnet:')).toBe(false);
    // No usenet client exists yet — an .nzb link can't be pushed anywhere.
    expect(isGrabbableLink('http://indexer.example.org/getnzb?id=1.nzb')).toBe(false);
    expect(isGrabbableLink('https://indexer.example.org/comments/123')).toBe(false);
    expect(isGrabbableLink('ftp://indexer.example.org/file.torrent')).toBe(false);
    expect(isGrabbableLink('file:///file.torrent')).toBe(false);
    expect(isGrabbableLink('not a url')).toBe(false);
  });
});

describe('torrentIdFromMagnet', () => {
  it('extracts the 40-hex btih and lowercases it', () => {
    expect(torrentIdFromMagnet(MAGNET)).toBe(HASH);
    expect(
      torrentIdFromMagnet(`magnet:?xt=urn:btih:${HASH.toUpperCase()}&tr=http://t/`),
    ).toBe(HASH);
  });

  it('returns null for anything but the 40-hex shape', () => {
    expect(torrentIdFromMagnet('magnet:?xt=urn:btih:short')).toBe(null);
    expect(torrentIdFromMagnet('magnet:?xt=urn:btih:base32-ish-not-hex!!')).toBe(null);
    expect(torrentIdFromMagnet('http://indexer.example.org/file.torrent')).toBe(null);
    expect(torrentIdFromMagnet('magnet:')).toBe(null);
  });
});

describe('createGrabService — grab', () => {
  it('rejects ungrabbable links before touching anything else', async () => {
    const { service, addCalls } = createHarness();
    expect(
      await grabErrorCode(
        service.grab(grabRequest({ downloadUrl: 'https://indexer.example.org/comments/1' })),
      ),
    ).toBe('400:not_grabbable');
    expect(addCalls).toHaveLength(0);
  });

  it('404s a series that no longer exists', async () => {
    const { service } = createHarness({ scopeExists: false });
    expect(await grabErrorCode(service.grab(grabRequest()))).toBe('404:not_found');
  });

  it('records the grab with the default client, module category and episode scope', async () => {
    const { service, grabStore, addCalls } = createHarness();
    const result = await service.grab(
      grabRequest({ guid: 'guid-1', size: 2048, seeders: 7, category: 5040 }),
      { episodeIds: ['ep-1', 'ep-2'] },
    );
    expect(addCalls).toHaveLength(1);
    expect(addCalls[0]!.clientId).toBe('c1');
    expect(addCalls[0]!.request).toEqual({ link: MAGNET, category: 'tv' });
    expect(grabStore.inserts).toHaveLength(1);
    const { row, episodeIds } = grabStore.inserts[0]!;
    expect(row).toMatchObject({
      moduleId: 'tv',
      seriesId: SERIES_ID,
      title: 'Show.S01E02.1080p.WEB-DL',
      downloadUrl: MAGNET,
      guid: 'guid-1',
      size: 2048,
      seeders: 7,
      category: 5040,
      clientId: 'c1',
      torrentId: `added-${HASH}`,
      status: 'sent',
      reason: null,
      rootFolderId: null,
    });
    expect(episodeIds).toEqual(['ep-1', 'ep-2']);
    // The returned record carries the client's name for the wire mapping.
    expect(result.clientName).toBe('Home Transmission');
    expect(result.status).toBe('sent');
  });

  it('prefers the request clientId over the module default', async () => {
    const { service, addCalls } = createHarness({
      clients: [clientDto(), clientDto({ id: 'c2', name: 'Backup' })],
      defaults: {
        defaultClients: { tv: 'c1', movies: null, music: null, books: null },
      },
    });
    const result = await service.grab(grabRequest({ clientId: 'c2' }));
    expect(addCalls[0]!.clientId).toBe('c2');
    expect(result.clientName).toBe('Backup');
  });

  it('answers no_default_client when the module has no default client', async () => {
    const { service } = createHarness({
      defaults: {
        defaultClients: { tv: null, movies: null, music: null, books: null },
      },
    });
    expect(await grabErrorCode(service.grab(grabRequest()))).toBe('400:no_default_client');
  });

  it('404s when the default client row is gone', async () => {
    const { service } = createHarness({ clients: [] });
    expect(await grabErrorCode(service.grab(grabRequest()))).toBe('400:not_found');
  });

  it('validates the root-folder override: unknown or wrong-module ids are not_found', async () => {
    const tvFolder: RootFolderRow = {
      id: 'rf-tv',
      moduleId: 'tv',
      path: '/library',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    };
    const moviesFolder: RootFolderRow = {
      id: 'rf-movies',
      moduleId: 'movies',
      path: '/movies',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    };
    const unknown = randomUUID();
    const missing = createHarness({ rootFolders: [tvFolder, moviesFolder] });
    expect(
      await grabErrorCode(missing.service.grab(grabRequest({ rootFolderId: unknown }))),
    ).toBe('400:not_found');
    expect(
      await grabErrorCode(
        missing.service.grab(grabRequest({ rootFolderId: 'rf-movies' })),
      ),
    ).toBe('400:not_found');
    const valid = createHarness({ rootFolders: [tvFolder] });
    await valid.service.grab(grabRequest({ rootFolderId: 'rf-tv' }));
    expect(valid.grabStore.inserts[0]!.row.rootFolderId).toBe('rf-tv');
  });

  it('applies the client stored seed limits to the add request (#33 apply-at-grab)', async () => {
    const { service, addCalls } = createHarness({
      clients: [clientDto({ seedRatioLimit: 2.5, seedLimitMinutes: 300 })],
    });
    await service.grab(grabRequest());
    expect(addCalls[0]!.request).toEqual({
      link: MAGNET,
      category: 'tv',
      seedRatioLimit: 2.5,
      seedLimitMinutes: 300,
    });
  });

  it('derives the torrentId from the magnet when the client reports no identity', async () => {
    const { service, grabStore } = createHarness({
      // qBittorrent's add endpoint returns no body identity.
      addResult: { id: null, name: null, duplicate: false },
    });
    await service.grab(grabRequest());
    expect(grabStore.inserts[0]!.row.torrentId).toBe(HASH);
  });

  it('records a duplicate add like any other grab', async () => {
    const { service, grabStore } = createHarness({
      addResult: { id: `added-${HASH}`, name: 'Release', duplicate: true },
    });
    const result = await service.grab(grabRequest());
    expect(grabStore.inserts).toHaveLength(1);
    expect(result.torrentId).toBe(`added-${HASH}`);
  });

  it('records a refused release as a failed grab, and still reports the refusal (#284)', async () => {
    const refusal = new DownloadClientError(502, 'add_rejected');
    const { service, grabStore } = createHarness({ addError: refusal });
    await expect(
      service.grab(grabRequest({ guid: 'guid-1' }), { episodeIds: ['ep-1'] }),
    ).rejects.toBe(refusal);
    expect(grabStore.inserts).toHaveLength(1);
    expect(grabStore.inserts[0]).toMatchObject({
      row: {
        seriesId: SERIES_ID,
        guid: 'guid-1',
        clientId: 'c1',
        torrentId: null,
        status: 'failed',
        reason: 'add_rejected',
      },
      episodeIds: ['ep-1'],
    });
  });

  it('records nothing when the client itself failed', async () => {
    // Not the release's fault: the next sweep should try it again.
    const outage = new DownloadClientError(502, 'unreachable');
    const { service, grabStore } = createHarness({ addError: outage });
    await expect(service.grab(grabRequest())).rejects.toBe(outage);
    expect(grabStore.inserts).toHaveLength(0);
  });
});

describe('createGrabService — listBySeries', () => {
  it('delegates to the store with the history cap', async () => {
    const { service, grabStore } = createHarness();
    await service.listBySeries(SERIES_ID);
    expect(grabStore.listCalls).toEqual([{ seriesId: SERIES_ID, limit: 100 }]);
  });
});

describe('createGrabService — movie scope (#145)', () => {
  /** The movies-module instance: its own acquisition default, its own scope check. */
  function movieHarness(options: ServiceHarnessOptions = {}) {
    return createHarness({
      moduleId: 'movies',
      defaults: {
        defaultClients: { tv: null, movies: 'c1', music: null, books: null },
      },
      ...options,
    });
  }

  it('records the grab under the movie scope column with the movies category', async () => {
    const { service, grabStore, addCalls } = movieHarness();
    const result = await service.grab(movieGrabRequest({ guid: 'guid-9', size: 8192 }));
    expect(addCalls[0]!.request).toEqual({ link: MAGNET, category: 'movies' });
    expect(grabStore.inserts).toHaveLength(1);
    expect(grabStore.inserts[0]!.row).toMatchObject({
      moduleId: 'movies',
      seriesId: null,
      movieId: MOVIE_ID,
      title: 'Ocean\'s.Eleven.2001.1080p.BluRay',
      downloadUrl: MAGNET,
      guid: 'guid-9',
      size: 8192,
      clientId: 'c1',
      torrentId: `added-${HASH}`,
      status: 'sent',
      reason: null,
      rootFolderId: null,
    });
    expect(grabStore.inserts[0]!.episodeIds).toEqual([]);
    expect(result.clientName).toBe('Home Transmission');
    expect(result.status).toBe('sent');
  });

  it('404s a movie that no longer exists', async () => {
    const { service } = movieHarness({ scopeExists: false });
    expect(await grabErrorCode(service.grab(movieGrabRequest()))).toBe('404:not_found');
  });

  it('does not fall back to another module\'s default client', async () => {
    const { service } = createHarness({
      moduleId: 'movies',
      defaults: {
        defaultClients: { tv: 'c1', movies: null, music: null, books: null },
      },
    });
    expect(await grabErrorCode(service.grab(movieGrabRequest()))).toBe('400:no_default_client');
  });

  it('delegates listByMovie to the store with the history cap', async () => {
    const { service, grabStore } = movieHarness();
    await service.listByMovie(MOVIE_ID);
    expect(grabStore.listMovieCalls).toEqual([{ movieId: MOVIE_ID, limit: 100 }]);
  });
});

describe('createGrabService — music scope (#161)', () => {
  /** The music-module instance: its own acquisition default, its own scope check. */
  function musicHarness(options: ServiceHarnessOptions = {}) {
    return createHarness({
      moduleId: 'music',
      defaults: {
        defaultClients: { tv: null, movies: null, music: 'c1', books: null },
      },
      ...options,
    });
  }

  it('records the grab under the album scope column with the music category', async () => {
    const { service, grabStore, addCalls } = musicHarness();
    const result = await service.grab(musicGrabRequest({ guid: 'guid-9', size: 307200 }));
    expect(addCalls[0]!.request).toEqual({ link: MAGNET, category: 'music' });
    expect(grabStore.inserts).toHaveLength(1);
    expect(grabStore.inserts[0]!.row).toMatchObject({
      moduleId: 'music',
      seriesId: null,
      movieId: null,
      albumId: ALBUM_ID,
      title: 'Radiohead - Ok Computer (1997) [FLAC]',
      downloadUrl: MAGNET,
      guid: 'guid-9',
      size: 307200,
      clientId: 'c1',
      torrentId: `added-${HASH}`,
      status: 'sent',
      reason: null,
      rootFolderId: null,
    });
    // The album scope rides the row itself — no episode mapping table.
    expect(grabStore.inserts[0]!.episodeIds).toEqual([]);
    expect(result.clientName).toBe('Home Transmission');
    expect(result.status).toBe('sent');
  });

  it('404s an album that no longer exists', async () => {
    const { service } = musicHarness({ scopeExists: false });
    expect(await grabErrorCode(service.grab(musicGrabRequest()))).toBe('404:not_found');
  });

  it('does not fall back to another module\'s default client', async () => {
    const { service } = createHarness({
      moduleId: 'music',
      defaults: {
        defaultClients: { tv: 'c1', movies: null, music: null, books: null },
      },
    });
    expect(await grabErrorCode(service.grab(musicGrabRequest()))).toBe('400:no_default_client');
  });

  it('delegates listByAlbum to the store with the history cap', async () => {
    const { service, grabStore } = musicHarness();
    await service.listByAlbum(ALBUM_ID);
    expect(grabStore.listAlbumCalls).toEqual([{ albumId: ALBUM_ID, limit: 100 }]);
  });
});

describe('createGrabService — book scope (#176)', () => {
  /** The books-module instance: its own acquisition default, its own scope check. */
  function bookHarness(options: ServiceHarnessOptions = {}) {
    return createHarness({
      moduleId: 'books',
      defaults: {
        defaultClients: { tv: null, movies: null, music: null, books: 'c1' },
      },
      ...options,
    });
  }

  it('records the grab under the book scope column with the books category', async () => {
    const { service, grabStore, addCalls } = bookHarness();
    const result = await service.grab(bookGrabRequest({ guid: 'guid-9', size: 1024 }));
    expect(addCalls[0]!.request).toEqual({ link: MAGNET, category: 'books' });
    expect(grabStore.inserts).toHaveLength(1);
    expect(grabStore.inserts[0]!.row).toMatchObject({
      moduleId: 'books',
      seriesId: null,
      movieId: null,
      albumId: null,
      bookId: BOOK_ID,
      title: 'Andy Weir - The Martian (2011) [EPUB]',
      downloadUrl: MAGNET,
      guid: 'guid-9',
      size: 1024,
      clientId: 'c1',
      torrentId: `added-${HASH}`,
      status: 'sent',
      reason: null,
      rootFolderId: null,
    });
    // The book scope rides the row itself — no episode mapping table.
    expect(grabStore.inserts[0]!.episodeIds).toEqual([]);
    expect(result.clientName).toBe('Home Transmission');
    expect(result.status).toBe('sent');
  });

  it('404s a book that no longer exists', async () => {
    const { service } = bookHarness({ scopeExists: false });
    expect(await grabErrorCode(service.grab(bookGrabRequest()))).toBe('404:not_found');
  });

  it('does not fall back to another module\'s default client', async () => {
    const { service } = createHarness({
      moduleId: 'books',
      defaults: {
        defaultClients: { tv: 'c1', movies: null, music: null, books: null },
      },
    });
    expect(await grabErrorCode(service.grab(bookGrabRequest()))).toBe('400:no_default_client');
  });

  it('delegates listByBook to the store with the history cap', async () => {
    const { service, grabStore } = bookHarness();
    await service.listByBook(BOOK_ID);
    expect(grabStore.listBookCalls).toEqual([{ bookId: BOOK_ID, limit: 100 }]);
  });
});