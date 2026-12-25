import { describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../lib/crypto.js';
import type { HttpFetch } from '../media-servers/clients.js';
import type { MediaServerRow, MediaServerStore } from '../media-servers/store.js';
import { msToJellyfinTicks } from './jellyfin.js';
import { syncLibrary, syncServer } from './sync.js';
import type { DiscoveredItem } from './types.js';
import type { LibraryInsert, LibraryPatch, LibraryRow, LibraryStore } from './store.js';

const CREDENTIAL_KEY = 'a'.repeat(64);
const T1 = new Date(1_733_040_000_000);
const T3 = new Date(1_733_212_800_000);

const logger = { warn: vi.fn() };

function plexServerRow(overrides: Partial<MediaServerRow> = {}): MediaServerRow {
  return {
    id: 'server-1',
    name: 'Plex',
    type: 'plex',
    url: 'http://plex.local:32400',
    credential: encryptSecret(CREDENTIAL_KEY, 'plex-token'),
    createdAt: new Date('2026-12-01T00:00:00Z'),
    health: null,
    ...overrides,
  };
}

function jellyfinServerRow(): MediaServerRow {
  return {
    id: 'server-2',
    name: 'Jellyfin',
    type: 'jellyfin',
    url: 'http://jellyfin.local:8096',
    credential: encryptSecret(CREDENTIAL_KEY, 'jellyfin-key'),
    createdAt: new Date('2026-12-01T00:00:00Z'),
    health: null,
  };
}

interface FakeRoute {
  /** Substring-matched against the request URL; longest pattern wins. */
  pattern: string;
  /** Evaluated per call so tests can mutate the "server" between syncs. */
  spec: () => { status?: number; xml?: string; json?: unknown };
}

function fakeFetch(input: FakeRoute[]): { fn: HttpFetch; calls: string[] } {
  const calls: string[] = [];
  // Longest-first: '/library/sections/1/all' contains '/library/sections',
  // so specific routes must be checked before generic ones.
  const routes = [...input].sort((a, b) => b.pattern.length - a.pattern.length);
  const fn: HttpFetch = async (url) => {
    calls.push(url);
    const route = routes.find((candidate) => url.includes(candidate.pattern));
    if (!route) {
      throw new Error('fakeFetch: unmatched url');
    }
    const spec = route.spec();
    return {
      status: spec.status ?? 200,
      headers: { get: () => null },
      json: async () => spec.json ?? {},
      text: async () => spec.xml ?? '',
    };
  };
  return { fn, calls };
}

function fakeMediaServerStore(servers: MediaServerRow[]): MediaServerStore {
  const byId = new Map(servers.map((server) => [server.id, server]));
  return {
    list: vi.fn(async () => servers),
    getById: vi.fn(async (id: string) => byId.get(id) ?? null),
    // The engine only reads servers; the rest would be a bug to call.
    insert: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    setHealth: vi.fn(),
  } as unknown as MediaServerStore;
}

/**
 * In-memory LibraryStore: cursors actually evolve between syncs, so
 * incremental behavior is tested through two real engine runs, not mocks.
 */
function createFakeLibraryStore() {
  const libraries = new Map<string, LibraryRow>();
  const items = new Map<string, Map<string, { updatedAt: Date | null; changeKey: string | null }>>();
  let nextId = 1;
  // Intentionally NOT annotated as LibraryStore: the tests assert against
  // the vi.fn mock typing (.mock.calls) and read the internal state maps.
  const store = {
    libraries,
    items,
    listLibraries: vi.fn(async (mediaServerId?: string) =>
      [...libraries.values()].filter(
        (library) => !mediaServerId || library.mediaServerId === mediaServerId,
      ),
    ),
    getLibraryById: vi.fn(async (id: string) => libraries.get(id) ?? null),
    findLibrary: vi.fn(
      async (mediaServerId: string, externalId: string) =>
        [...libraries.values()].find(
          (library) => library.mediaServerId === mediaServerId && library.externalId === externalId,
        ) ?? null,
    ),
    insertLibrary: vi.fn(async (row: LibraryInsert) => {
      const created: LibraryRow = {
        id: `lib-${nextId++}`,
        syncState: 'idle',
        lastSyncAt: null,
        lastError: null,
        itemCount: 0,
        ...row,
      };
      libraries.set(created.id, created);
      items.set(created.id, new Map());
      return created;
    }),
    updateLibrary: vi.fn(async (id: string, patch: LibraryPatch) => {
      const existing = libraries.get(id);
      if (!existing) {
        return null;
      }
      Object.assign(existing, patch);
      return existing;
    }),
    deleteLibrary: vi.fn(async (id: string) => {
      items.delete(id);
      return libraries.delete(id);
    }),
    getItemCursors: vi.fn(
      async (libraryId: string) =>
        new Map<string, { updatedAt: Date | null; changeKey: string | null }>(
          items.get(libraryId) ?? [],
        ),
    ),
    upsertItems: vi.fn(async (libraryId: string, discovered: DiscoveredItem[]) => {
      const bucket =
        items.get(libraryId) ?? new Map<string, { updatedAt: Date | null; changeKey: string | null }>();
      items.set(libraryId, bucket);
      for (const item of discovered) {
        bucket.set(item.externalId, { updatedAt: item.updatedAt, changeKey: item.changeKey });
      }
    }),
    deleteItems: vi.fn(async (libraryId: string, externalIds: string[]) => {
      const bucket = items.get(libraryId);
      if (!bucket) {
        return 0;
      }
      let deleted = 0;
      for (const externalId of externalIds) {
        if (bucket.delete(externalId)) {
          deleted += 1;
        }
      }
      return deleted;
    }),
  };
  return { store, libraries, items };
}

const SECTIONS_MOVIES_PHOTOS = `<?xml version="1.0" encoding="UTF-8"?>
<MediaContainer>
  <Directory key="1" title="Movies" type="movie"><Location path="/data/movies"/></Directory>
  <Directory key="2" title="Photos" type="photo"/>
</MediaContainer>`;

const SECTIONS_MOVIES_ONLY = `<?xml version="1.0" encoding="UTF-8"?>
<MediaContainer>
  <Directory key="1" title="Movies Renamed" type="movie"><Location path="/data/movies"/></Directory>
</MediaContainer>`;

const SECTIONS_TWO_MOVIES = `<?xml version="1.0" encoding="UTF-8"?>
<MediaContainer>
  <Directory key="1" title="Movies" type="movie"/>
  <Directory key="2" title="More Movies" type="movie"/>
</MediaContainer>`;

// Real Plex lists movie-section items as <Video> elements when the walker
// requests them with the documented type=1 filter (issue #275).
const PAGE_10_11 = `<MediaContainer totalSize="2">` +
  `<Video ratingKey="10" title="Movie A" type="movie" year="2020" updatedAt="1733040000"/>` +
  `<Video ratingKey="11" title="Movie B" type="movie" updatedAt="1733126400"/>` +
  `</MediaContainer>`;

const PAGE_10V2_12_13 = `<MediaContainer totalSize="3">` +
  `<Video ratingKey="10" title="Movie A v2" type="movie" updatedAt="1733212800"/>` +
  `<Video ratingKey="12" title="Movie C" type="movie" updatedAt="1733040000"/>` +
  `<Video ratingKey="13" title="Bare" type="movie"/>` +
  `</MediaContainer>`;

function plexDeps(store: LibraryStore, fetchImpl: HttpFetch, servers: MediaServerRow[] = [plexServerRow()]) {
  return {
    libraryStore: store,
    mediaServerStore: fakeMediaServerStore(servers),
    credentialKey: CREDENTIAL_KEY,
    fetchImpl,
  };
}

function findLibrary(store: { libraries: Map<string, LibraryRow> }, externalId: string): LibraryRow {
  const library = [...store.libraries.values()].find((row) => row.externalId === externalId);
  if (!library) {
    throw new Error(`library ${externalId} not found in fake store`);
  }
  return library;
}

describe('syncServer (Plex)', () => {
  it('first sync inserts libraries, walks mapped ones, skips unmapped content', async () => {
    const { store } = createFakeLibraryStore();
    const { fn, calls } = fakeFetch([
      { pattern: '/library/sections', spec: () => ({ xml: SECTIONS_MOVIES_PHOTOS }) },
      { pattern: '/library/sections/1/all', spec: () => ({ xml: PAGE_10_11 }) },
    ]);
    const result = await syncServer(
      'server-1',
      plexDeps(store, fn),
      logger,
    );
    expect(result).toEqual({ serverId: 'server-1', libraries: 2, synced: 1, skipped: 1, errors: 0 });

    expect(store.insertLibrary).toHaveBeenCalledTimes(2);
    expect(store.insertLibrary).toHaveBeenCalledWith({
      mediaServerId: 'server-1',
      externalId: '1',
      contentType: 'movie',
      moduleId: 'movies',
      name: 'Movies',
      path: '/data/movies',
    });
    expect(store.insertLibrary).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: '2', contentType: 'photo', moduleId: null }),
    );

    // Only the mapped library is walked; the photo section is never fetched.
    expect(calls.some((url) => url.includes('/sections/2/'))).toBe(false);
    expect(store.upsertItems).toHaveBeenCalledTimes(1);
    const upsert = store.upsertItems.mock.calls[0];
    expect(upsert?.[1].map((item) => item.externalId)).toEqual(['10', '11']);
    expect(upsert?.[1][0]).toMatchObject({
      title: 'Movie A',
      year: 2020,
      updatedAt: T1,
    });

    const movies = findLibrary(store, '1');
    expect(movies).toMatchObject({ syncState: 'idle', lastError: null, itemCount: 2 });
    expect(movies.lastSyncAt).toBeInstanceOf(Date);
    const photos = findLibrary(store, '2');
    expect(photos).toMatchObject({ syncState: 'idle', itemCount: 0, lastSyncAt: null });
  });

  it('marks the library syncing while the item walk runs', async () => {
    const { store } = createFakeLibraryStore();
    let observed: string | null = null;
    const { fn } = fakeFetch([
      { pattern: '/library/sections', spec: () => ({ xml: SECTIONS_MOVIES_ONLY }) },
      {
        pattern: '/library/sections/1/all',
        spec: () => {
          // Snapshot the row mid-walk: the Settings UI polls this state and
          // must see 'syncing' while the walk is in flight.
          observed = findLibrary(store, '1').syncState;
          return { xml: PAGE_10_11 };
        },
      },
    ]);
    await syncServer('server-1', plexDeps(store, fn), logger);
    expect(observed).toBe('syncing');
  });

  it('re-sync writes only changed rows, prunes deletions and advances cursors', async () => {
    let itemsXml = PAGE_10_11;
    const { store } = createFakeLibraryStore();
    const { fn } = fakeFetch([
      { pattern: '/library/sections', spec: () => ({ xml: SECTIONS_MOVIES_PHOTOS }) },
      { pattern: '/library/sections/1/all', spec: () => ({ xml: itemsXml }) },
    ]);
    const deps = plexDeps(store, fn);
    await syncServer('server-1', deps, logger);
    const movies = findLibrary(store, '1');
    expect([...(store.items.get(movies.id)?.keys() ?? [])].sort()).toEqual(['10', '11']);

    // Server side: item 10 edited (newer mtime), item 11 deleted, item 12+13 added.
    itemsXml = PAGE_10V2_12_13;
    store.upsertItems.mockClear();
    store.deleteItems.mockClear();
    const result = await syncServer('server-1', deps, logger);
    expect(result).toMatchObject({ synced: 1, errors: 0 });

    const written = store.upsertItems.mock.calls[0]?.[1] ?? [];
    expect(written.map((item) => item.externalId).sort()).toEqual(['10', '12', '13']);
    expect(written.find((item) => item.externalId === '10')?.title).toBe('Movie A v2');
    expect(store.deleteItems).toHaveBeenCalledWith(movies.id, ['11']);
    expect(movies.itemCount).toBe(3);
    expect(movies.lastError).toBeNull();
    // Cursors advanced: stored mtimes now match the second walk.
    const cursors = store.items.get(movies.id);
    expect(cursors?.get('10')?.updatedAt).toEqual(T3);
    expect(cursors?.get('13')?.updatedAt).toBeNull();
    // Plex never fingerprints — the change key stays null (issue #97).
    expect(cursors?.get('10')?.changeKey).toBeNull();
  });

  it('keeps every item when a populated library is suddenly listed empty (#277)', async () => {
    let itemsXml = PAGE_10_11;
    const { store } = createFakeLibraryStore();
    const { fn } = fakeFetch([
      { pattern: '/library/sections', spec: () => ({ xml: SECTIONS_MOVIES_ONLY }) },
      { pattern: '/library/sections/1/all', spec: () => ({ xml: itemsXml }) },
    ]);
    const deps = plexDeps(store, fn);
    await syncServer('server-1', deps, logger);
    const movies = findLibrary(store, '1');
    const syncedAt = movies.lastSyncAt;

    // The drive behind the section is not mounted: the section is still
    // there, its listing is a valid but empty page.
    itemsXml = '<MediaContainer totalSize="0"></MediaContainer>';
    const result = await syncServer('server-1', deps, logger);

    expect(result).toMatchObject({ synced: 0, errors: 1 });
    expect(store.deleteItems).not.toHaveBeenCalled();
    expect([...(store.items.get(movies.id)?.keys() ?? [])].sort()).toEqual(['10', '11']);
    expect(movies).toMatchObject({ syncState: 'error', lastError: 'empty_listing', itemCount: 2 });
    expect(movies.lastSyncAt).toBe(syncedAt);

    // The drive is back, one movie really is gone: normal pruning resumes.
    itemsXml = PAGE_10V2_12_13;
    await syncServer('server-1', deps, logger);
    expect(store.deleteItems).toHaveBeenCalledWith(movies.id, ['11']);
    expect(movies).toMatchObject({ syncState: 'idle', lastError: null, itemCount: 3 });
  });

  it('syncs a library that never had items without an error', async () => {
    const { store } = createFakeLibraryStore();
    const { fn } = fakeFetch([
      { pattern: '/library/sections', spec: () => ({ xml: SECTIONS_MOVIES_ONLY }) },
      {
        pattern: '/library/sections/1/all',
        spec: () => ({ xml: '<MediaContainer totalSize="0"></MediaContainer>' }),
      },
    ]);
    const result = await syncServer('server-1', plexDeps(store, fn), logger);
    expect(result).toMatchObject({ synced: 1, errors: 0 });
    expect(findLibrary(store, '1')).toMatchObject({ syncState: 'idle', lastError: null, itemCount: 0 });
  });

  it('an unchanged re-sync writes no item rows at all', async () => {
    const { store } = createFakeLibraryStore();
    const { fn } = fakeFetch([
      { pattern: '/library/sections', spec: () => ({ xml: SECTIONS_MOVIES_PHOTOS }) },
      { pattern: '/library/sections/1/all', spec: () => ({ xml: PAGE_10V2_12_13 }) },
    ]);
    const deps = plexDeps(store, fn);
    await syncServer('server-1', deps, logger);
    const movies = findLibrary(store, '1');

    store.upsertItems.mockClear();
    store.deleteItems.mockClear();
    const result = await syncServer('server-1', deps, logger);
    expect(result).toMatchObject({ synced: 1, errors: 0 });
    expect(store.upsertItems).not.toHaveBeenCalled();
    expect(store.deleteItems).not.toHaveBeenCalled();
    expect(movies).toMatchObject({ syncState: 'idle', lastError: null, itemCount: 3 });
    expect(movies.lastSyncAt).toBeInstanceOf(Date);
  });

  it('refreshes renamed sections and deletes rows whose section vanished', async () => {
    let sectionsXml = SECTIONS_MOVIES_PHOTOS;
    const { store } = createFakeLibraryStore();
    const { fn } = fakeFetch([
      { pattern: '/library/sections', spec: () => ({ xml: sectionsXml }) },
      { pattern: '/library/sections/1/all', spec: () => ({ xml: PAGE_10_11 }) },
    ]);
    const deps = plexDeps(store, fn);
    await syncServer('server-1', deps, logger);
    const photos = findLibrary(store, '2');

    sectionsXml = SECTIONS_MOVIES_ONLY;
    const result = await syncServer('server-1', deps, logger);
    expect(result).toMatchObject({ libraries: 1, synced: 1, skipped: 0, errors: 0 });
    expect(store.deleteLibrary).toHaveBeenCalledWith(photos.id);
    expect(findLibrary(store, '1').name).toBe('Movies Renamed');
    expect([...store.libraries.keys()]).toEqual([findLibrary(store, '1').id]);
  });

  it('isolates a failing library: static code on its row, the other still syncs', async () => {
    const { store } = createFakeLibraryStore();
    const { fn } = fakeFetch([
      { pattern: '/library/sections', spec: () => ({ xml: SECTIONS_TWO_MOVIES }) },
      { pattern: '/library/sections/1/all', spec: () => ({ xml: PAGE_10_11 }) },
      { pattern: '/library/sections/2/all', spec: () => ({ status: 500 }) },
    ]);
    const result = await syncServer('server-1', plexDeps(store, fn), logger);
    expect(result).toEqual({ serverId: 'server-1', libraries: 2, synced: 1, skipped: 0, errors: 1 });

    const broken = findLibrary(store, '2');
    expect(broken).toMatchObject({ syncState: 'error', lastError: 'unexpected_status_500' });
    expect(broken.itemCount).toBe(0);
    expect(broken.lastSyncAt).toBeNull();
    expect(findLibrary(store, '1')).toMatchObject({ syncState: 'idle', itemCount: 2 });
    expect(logger.warn).toHaveBeenCalledWith(
      { libraryId: broken.id, code: 'unexpected_status_500' },
      'Library sync failed',
    );
  });

  it('marks every library error when server-level discovery fails', async () => {
    const { store } = createFakeLibraryStore();
    await store.insertLibrary({
      mediaServerId: 'server-1',
      externalId: 'old',
      contentType: 'movie',
      moduleId: 'movies',
      name: 'Old',
      path: null,
    });
    const { fn } = fakeFetch([{ pattern: '/library/sections', spec: () => ({ status: 401 }) }]);
    const result = await syncServer('server-1', plexDeps(store, fn), logger);
    expect(result).toEqual({ serverId: 'server-1', libraries: 0, synced: 0, skipped: 0, errors: 1 });
    expect(findLibrary(store, 'old')).toMatchObject({ syncState: 'error', lastError: 'unauthorized' });
    expect(logger.warn).toHaveBeenCalledWith(
      { serverId: 'server-1', code: 'unauthorized' },
      'Media server library discovery failed',
    );
  });

  it('maps credential failures to static codes without any fetch', async () => {
    const { fn, calls } = fakeFetch([]);

    // Missing CREDENTIAL_KEY.
    const noKey = createFakeLibraryStore();
    await noKey.store.insertLibrary({
      mediaServerId: 'server-1',
      externalId: '1',
      contentType: 'movie',
      moduleId: 'movies',
      name: 'Movies',
      path: null,
    });
    const noKeyResult = await syncServer(
      'server-1',
      { ...plexDeps(noKey.store, fn), credentialKey: undefined },
      logger,
    );
    expect(noKeyResult.errors).toBe(1);
    expect(findLibrary(noKey.store, '1')).toMatchObject({
      syncState: 'error',
      lastError: 'credential_key_required',
    });

    // Server row without a stored credential.
    const noCredential = createFakeLibraryStore();
    const noCredentialResult = await syncServer(
      'server-1',
      plexDeps(noCredential.store, fn, [plexServerRow({ credential: null })]),
      logger,
    );
    expect(noCredentialResult.errors).toBe(1);

    // Tampered ciphertext decrypts to internal_error.
    const tampered = createFakeLibraryStore();
    const tamperedResult = await syncServer(
      'server-1',
      plexDeps(tampered.store, fn, [plexServerRow({ credential: 'not-valid-ciphertext' })]),
      logger,
    );
    expect(tamperedResult.errors).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'internal_error' }),
      'Media server library discovery failed',
    );
    expect(calls).toHaveLength(0);
  });
});

describe('syncServer (Jellyfin)', () => {
  it('syncs virtual folders and tick-based item cursors', async () => {
    const { store } = createFakeLibraryStore();
    const modifiedTicks = msToJellyfinTicks(T1);
    const { fn } = fakeFetch([
      {
        pattern: '/Library/VirtualFolders',
        spec: () => ({
          json: [{ Name: 'Movies', CollectionType: 'movies', ItemId: 'vf-1', Locations: ['/data/movies'] }],
        }),
      },
      {
        pattern: '/Items?',
        spec: () => ({
          json: {
            Items: [
              {
                Id: 'j1',
                Name: 'J Movie',
                Type: 'movie',
                DateModified: modifiedTicks,
                ProductionYear: 2021,
                ProviderIds: { Imdb: 'tt0111161' },
              },
            ],
            TotalRecordCount: 1,
          },
        }),
      },
    ]);
    const result = await syncServer(
      'server-2',
      {
        libraryStore: store,
        mediaServerStore: fakeMediaServerStore([jellyfinServerRow()]),
        credentialKey: CREDENTIAL_KEY,
        fetchImpl: fn,
      },
      logger,
    );
    expect(result).toEqual({ serverId: 'server-2', libraries: 1, synced: 1, skipped: 0, errors: 0 });
    expect(store.insertLibrary).toHaveBeenCalledWith({
      mediaServerId: 'server-2',
      externalId: 'vf-1',
      contentType: 'movies',
      moduleId: 'movies',
      name: 'Movies',
      path: '/data/movies',
    });
    const written = store.upsertItems.mock.calls[0]?.[1] ?? [];
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      externalId: 'j1',
      title: 'J Movie',
      year: 2021,
      guid: 'imdb://tt0111161',
      updatedAt: T1,
    });
  });

  // The live 12.4 listing shape verified during #97: no DateModified at all,
  // DateCreated as ISO-8601. Change propagation rides the fingerprint.
  function jellyfinDeps(store: LibraryStore, fetchImpl: HttpFetch) {
    return {
      libraryStore: store,
      mediaServerStore: fakeMediaServerStore([jellyfinServerRow()]),
      credentialKey: CREDENTIAL_KEY,
      fetchImpl,
    };
  }

  function twelveXPage(name: string, path: string) {
    return {
      json: {
        Items: [
          {
            Id: 'x1',
            Name: name,
            Type: 'movie',
            Path: path,
            ProductionYear: 2021,
            DateCreated: '2022-11-21T11:40:14.0000000Z',
          },
        ],
        TotalRecordCount: 1,
      },
    };
  }

  it('propagates 12.x edits through the fingerprint and stays quiet otherwise (issue #97)', async () => {
    let page = twelveXPage('J Movie 12x', '/data/movies/a.mkv');
    const { store } = createFakeLibraryStore();
    const { fn } = fakeFetch([
      {
        pattern: '/Library/VirtualFolders',
        spec: () => ({
          json: [{ Name: 'Movies', CollectionType: 'movies', ItemId: 'vf-1', Locations: ['/data/movies'] }],
        }),
      },
      { pattern: '/Items?', spec: () => page },
    ]);
    const deps = jellyfinDeps(store, fn);

    // First sync writes everything and stores the fingerprint.
    await syncServer('server-2', deps, logger);
    const movies = findLibrary(store, 'vf-1');
    const stored = store.items.get(movies.id)?.get('x1');
    expect(stored?.updatedAt).toBeNull();
    expect(stored?.changeKey).toMatch(/^[0-9a-f]{64}$/);

    // Unchanged re-sync: silent.
    store.upsertItems.mockClear();
    await syncServer('server-2', deps, logger);
    expect(store.upsertItems).not.toHaveBeenCalled();

    // Server-side edit visible in the listing (rename): propagates.
    page = twelveXPage('J Movie 12x v2', '/data/movies/a.mkv');
    await syncServer('server-2', deps, logger);
    const rewritten = store.upsertItems.mock.calls[0]?.[1] ?? [];
    expect(rewritten.map((item) => item.title)).toEqual(['J Movie 12x v2']);
    expect(store.items.get(movies.id)?.get('x1')?.changeKey).not.toBe(stored?.changeKey);

    // And then settles again.
    store.upsertItems.mockClear();
    await syncServer('server-2', deps, logger);
    expect(store.upsertItems).not.toHaveBeenCalled();
  });

  it('rewrites a 12.x row once when its stored fingerprint is missing (pre-migration)', async () => {
    const { store } = createFakeLibraryStore();
    const { fn } = fakeFetch([
      {
        pattern: '/Library/VirtualFolders',
        spec: () => ({
          json: [{ Name: 'Movies', CollectionType: 'movies', ItemId: 'vf-1', Locations: ['/data/movies'] }],
        }),
      },
      { pattern: '/Items?', spec: () => twelveXPage('J Movie 12x', '/data/movies/a.mkv') },
    ]);
    const deps = jellyfinDeps(store, fn);
    await syncServer('server-2', deps, logger);
    const movies = findLibrary(store, 'vf-1');

    // Simulate a row synced before the change_key column existed.
    store.items.get(movies.id)?.set('x1', { updatedAt: null, changeKey: null });
    store.upsertItems.mockClear();
    await syncServer('server-2', deps, logger);
    expect((store.upsertItems.mock.calls[0]?.[1] ?? []).map((item) => item.externalId)).toEqual(['x1']);

    // The rewritten row now carries the fingerprint: the next sync is quiet.
    store.upsertItems.mockClear();
    await syncServer('server-2', deps, logger);
    expect(store.upsertItems).not.toHaveBeenCalled();
  });
});

describe('syncLibrary', () => {
  it('syncs one targeted library without rediscovering sections', async () => {
    const { store } = createFakeLibraryStore();
    const inserted = await store.insertLibrary({
      mediaServerId: 'server-1',
      externalId: '1',
      contentType: 'movie',
      moduleId: 'movies',
      name: 'Movies',
      path: null,
    });
    const { fn, calls } = fakeFetch([
      { pattern: '/library/sections/1/all', spec: () => ({ xml: PAGE_10_11 }) },
    ]);
    const outcome = await syncLibrary(inserted.id, plexDeps(store, fn), logger);
    expect(outcome).toEqual({ libraryId: inserted.id, status: 'synced', written: 2 });
    expect(calls.every((url) => !url.endsWith('/library/sections'))).toBe(true);
    expect(store.upsertItems).toHaveBeenCalledWith(inserted.id, expect.arrayContaining([
      expect.objectContaining({ externalId: '10' }),
    ]));
  });

  it('skips unmapped libraries and 404s unknown ones', async () => {
    const { store } = createFakeLibraryStore();
    const { fn, calls } = fakeFetch([]);
    const deps = plexDeps(store, fn);

    const unmapped = await store.insertLibrary({
      mediaServerId: 'server-1',
      externalId: '2',
      contentType: 'photo',
      moduleId: null,
      name: 'Photos',
      path: null,
    });
    expect(await syncLibrary(unmapped.id, deps, logger)).toEqual({
      libraryId: unmapped.id,
      status: 'skipped',
    });

    const missing = await syncLibrary('lib-does-not-exist', deps, logger);
    expect(missing).toEqual({ libraryId: 'lib-does-not-exist', status: 'error', code: 'not_found' });
    expect(calls).toHaveLength(0);
  });

  it('marks the row error when its server row is gone', async () => {
    const { store } = createFakeLibraryStore();
    const orphan = await store.insertLibrary({
      mediaServerId: 'server-gone',
      externalId: '1',
      contentType: 'movie',
      moduleId: 'movies',
      name: 'Movies',
      path: null,
    });
    const { fn } = fakeFetch([]);
    const outcome = await syncLibrary(orphan.id, plexDeps(store, fn, []), logger);
    expect(outcome).toEqual({ libraryId: orphan.id, status: 'error', code: 'not_found' });
    expect(findLibrary(store, '1')).toMatchObject({ syncState: 'error', lastError: 'not_found' });
  });
});