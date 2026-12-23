import { describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../lib/crypto.js';
import type { HttpFetch } from '../media-servers/clients.js';
import type { MediaServerRow, MediaServerStore } from '../media-servers/store.js';
import type { LibraryRow, LibraryStore } from '../libraries/store.js';
import { LIBRARY_SYNC_INTERVAL_MS, runLibrarySync } from './library-sync.js';

const CREDENTIAL_KEY = 'a'.repeat(64);
const SERVER_A = '11111111-1111-4111-8111-111111111111';
const SERVER_B = '22222222-2222-4222-8222-222222222222';
const LIBRARY_X = '33333333-3333-4333-8333-333333333333';

const logger = { warn: vi.fn() };

const EMPTY_SECTIONS = '<?xml version="1.0" encoding="UTF-8"?><MediaContainer></MediaContainer>';

function plexServer(id: string): MediaServerRow {
  return {
    id,
    name: `Plex ${id.slice(0, 4)}`,
    type: 'plex',
    url: 'http://plex.local:32400',
    credential: encryptSecret(CREDENTIAL_KEY, 'plex-token'),
    createdAt: new Date('2026-12-01T00:00:00Z'),
    health: null,
  };
}

function fakeFetch(): { fn: HttpFetch; calls: string[] } {
  const calls: string[] = [];
  const fn: HttpFetch = async (url) => {
    calls.push(url);
    if (url.includes('/library/sections')) {
      return {
        status: 200,
        headers: { get: () => null },
        json: async () => ({}),
        text: async () => EMPTY_SECTIONS,
      };
    }
    throw new Error('fakeFetch: unmatched url');
  };
  return { fn, calls };
}

function fakeMediaServerStore(
  servers: MediaServerRow[],
  options: { throwingId?: string } = {},
): MediaServerStore {
  const byId = new Map(servers.map((server) => [server.id, server]));
  return {
    list: vi.fn(async () => servers),
    getById: vi.fn(async (id: string) => {
      if (options.throwingId && id === options.throwingId) {
        throw new Error('db down');
      }
      return byId.get(id) ?? null;
    }),
    insert: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    setHealth: vi.fn(),
  } as unknown as MediaServerStore;
}

function fakeLibraryStore(library: LibraryRow | null): LibraryStore {
  return {
    listLibraries: vi.fn(async () => (library ? [library] : [])),
    getLibraryById: vi.fn(async (id: string) => (library && library.id === id ? library : null)),
    findLibrary: vi.fn(),
    insertLibrary: vi.fn(),
    updateLibrary: vi.fn(),
    deleteLibrary: vi.fn(),
    getItemCursors: vi.fn(),
    upsertItems: vi.fn(),
    deleteItems: vi.fn(),
  } as unknown as LibraryStore;
}

const UNMAPPED_LIBRARY: LibraryRow = {
  id: LIBRARY_X,
  mediaServerId: SERVER_A,
  externalId: '2',
  contentType: 'photo',
  moduleId: null,
  name: 'Photos',
  path: null,
  syncState: 'idle',
  lastSyncAt: null,
  lastError: null,
  itemCount: 0,
};

describe('runLibrarySync', () => {
  it('rejects unparseable payloads with a static message', async () => {
    const { fn } = fakeFetch();
    const deps = {
      libraryStore: fakeLibraryStore(null),
      mediaServerStore: fakeMediaServerStore([]),
      credentialKey: CREDENTIAL_KEY,
      fetchImpl: fn,
    };
    await expect(runLibrarySync('nonsense', deps, logger)).rejects.toThrow(
      'invalid_module_sync_job_payload',
    );
    await expect(runLibrarySync({ serverId: 'not-a-uuid' }, deps, logger)).rejects.toThrow(
      'invalid_module_sync_job_payload',
    );
    await expect(runLibrarySync(undefined, deps, logger)).rejects.toThrow(
      'invalid_module_sync_job_payload',
    );
    await expect(runLibrarySync('nonsense', deps, logger)).rejects.toMatchObject({
      code: 'invalid_module_sync_job_payload',
    });
  });

  it('sweep mode syncs every server and isolates a broken one', async () => {
    const { fn } = fakeFetch();
    const deps = {
      libraryStore: fakeLibraryStore(null),
      mediaServerStore: fakeMediaServerStore(
        [plexServer(SERVER_A), plexServer(SERVER_B)],
        { throwingId: SERVER_B },
      ),
      credentialKey: CREDENTIAL_KEY,
      fetchImpl: fn,
    };
    const result = await runLibrarySync({}, deps, logger);
    expect(result).toEqual({ mode: 'sweep', synced: 0, errors: 1 });
    expect(logger.warn).toHaveBeenCalledWith(
      { serverId: SERVER_B, code: 'internal_error' },
      'Library sync failed',
    );
  });

  it('sweep mode with no servers is a no-op', async () => {
    const { fn } = fakeFetch();
    const mediaServerStore = fakeMediaServerStore([]);
    const result = await runLibrarySync(
      {},
      {
        libraryStore: fakeLibraryStore(null),
        mediaServerStore,
        credentialKey: CREDENTIAL_KEY,
        fetchImpl: fn,
      },
      logger,
    );
    expect(result).toEqual({ mode: 'sweep', synced: 0, errors: 0 });
    expect(mediaServerStore.list).toHaveBeenCalledOnce();
  });

  it('a targeted server job touches only that server', async () => {
    const { fn } = fakeFetch();
    const mediaServerStore = fakeMediaServerStore([plexServer(SERVER_A), plexServer(SERVER_B)]);
    const result = await runLibrarySync(
      { serverId: SERVER_A },
      {
        libraryStore: fakeLibraryStore(null),
        mediaServerStore,
        credentialKey: CREDENTIAL_KEY,
        fetchImpl: fn,
      },
      logger,
    );
    expect(result).toEqual({ mode: 'server', synced: 0, errors: 0 });
    expect(mediaServerStore.list).not.toHaveBeenCalled();
    expect(mediaServerStore.getById).toHaveBeenCalledWith(SERVER_A);
    expect(mediaServerStore.getById).not.toHaveBeenCalledWith(SERVER_B);
  });

  it('a targeted library job wins when both ids are present', async () => {
    const { fn, calls } = fakeFetch();
    const deps = {
      libraryStore: fakeLibraryStore(UNMAPPED_LIBRARY),
      mediaServerStore: fakeMediaServerStore([plexServer(SERVER_A)]),
      credentialKey: CREDENTIAL_KEY,
      fetchImpl: fn,
    };
    const result = await runLibrarySync(
      { serverId: SERVER_A, libraryId: LIBRARY_X },
      deps,
      logger,
    );
    // Unmapped library: skipped without any HTTP traffic.
    expect(result).toEqual({ mode: 'library', synced: 0, errors: 0 });
    expect(calls).toHaveLength(0);
  });

  it('a targeted library job counts an unknown library as an error', async () => {
    const { fn } = fakeFetch();
    const result = await runLibrarySync(
      { libraryId: '44444444-4444-4444-8444-444444444444' },
      {
        libraryStore: fakeLibraryStore(null),
        mediaServerStore: fakeMediaServerStore([]),
        credentialKey: CREDENTIAL_KEY,
        fetchImpl: fn,
      },
      logger,
    );
    expect(result).toEqual({ mode: 'library', synced: 0, errors: 1 });
    expect(logger.warn).toHaveBeenCalledWith(
      { libraryId: '44444444-4444-4444-8444-444444444444' },
      'Library sync skipped: library not found',
    );
  });

  it('schedules the full sweep daily', () => {
    expect(LIBRARY_SYNC_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
  });
});