/**
 * Post-import catch-up tests (#294): refreshLibrariesForModules requests
 * scans only for the placed modules' libraries — one token resolution per
 * media server, per-library failure isolation — and createPostImportSync
 * makes both legs best-effort, so the catch-up can never fail an import.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RootFolderModule } from '@mediarr/shared';
import { encryptSecret } from '../lib/crypto.js';
import type { HttpFetch } from '../media-servers/clients.js';
import type { MediaServerRow } from '../media-servers/store.js';
import {
  createPostImportSync,
  refreshLibrariesForModules,
  type PostImportSyncDeps,
} from './post-import.js';
import type { LibraryRow } from './store.js';

const CREDENTIAL_KEY = 'a'.repeat(64);
const logger = { warn: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
});

function plexServerRow(overrides: Partial<MediaServerRow> = {}): MediaServerRow {
  return {
    id: 'server-plex',
    name: 'Plex',
    type: 'plex',
    url: 'http://plex.local:32400',
    credential: encryptSecret(CREDENTIAL_KEY, 'plex-token'),
    createdAt: new Date('2026-12-01T00:00:00Z'),
    health: null,
    ...overrides,
  };
}

function jellyfinServerRow(overrides: Partial<MediaServerRow> = {}): MediaServerRow {
  return {
    id: 'server-jellyfin',
    name: 'Jellyfin',
    type: 'jellyfin',
    url: 'http://jellyfin.local:8096',
    credential: encryptSecret(CREDENTIAL_KEY, 'jellyfin-key'),
    createdAt: new Date('2026-12-01T00:00:00Z'),
    health: null,
    ...overrides,
  };
}

function libraryRow(overrides: Partial<LibraryRow> & { id: string }): LibraryRow {
  return {
    mediaServerId: 'server-plex',
    externalId: 'ext-1',
    contentType: 'movie',
    moduleId: 'movies',
    name: 'Movies',
    path: '/data/movies',
    syncState: 'idle',
    lastSyncAt: null,
    lastError: null,
    itemCount: 0,
    ...overrides,
  };
}

interface FakeReply {
  status?: number;
  error?: Error;
}

interface FakeCall {
  url: string;
  method?: string;
  headers?: Record<string, string>;
}

function fakeFetch(replies: FakeReply[]): { fn: HttpFetch; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  let index = 0;
  const fn: HttpFetch = async (url, init) => {
    calls.push({ url, method: init?.method, headers: init?.headers });
    const reply = replies[index++];
    if (reply === undefined) {
      throw new Error('fakeFetch: no reply left');
    }
    if (reply.error !== undefined) {
      throw reply.error;
    }
    return {
      status: reply.status ?? 204,
      headers: { get: () => null },
      json: async () => ({}),
      text: async () => '',
    };
  };
  return { fn, calls };
}

interface DepsInput {
  servers?: MediaServerRow[];
  libraries?: LibraryRow[];
  fetchImpl?: HttpFetch;
  credentialKey?: string;
  /** Overrides the default getById fake — for tests that count lookups. */
  mediaServerStore?: { getById(id: string): Promise<MediaServerRow | null> };
  /** Overrides the default listLibraries fake — for the failing-leg test. */
  libraryStore?: { listLibraries(): Promise<LibraryRow[]> };
}

function deps(input: DepsInput): PostImportSyncDeps {
  const servers = input.servers ?? [];
  const byId = new Map(servers.map((server) => [server.id, server]));
  return {
    libraryStore:
      input.libraryStore ?? {
        listLibraries: async () => input.libraries ?? [],
      },
    mediaServerStore:
      input.mediaServerStore ?? {
        getById: async (id: string) => byId.get(id) ?? null,
      },
    credentialKey: 'credentialKey' in input ? input.credentialKey : CREDENTIAL_KEY,
    fetchImpl: input.fetchImpl,
  };
}

describe('refreshLibrariesForModules (#294)', () => {
  it('requests scans only for the placed modules\' libraries, per server type', async () => {
    const { fn, calls } = fakeFetch([{}, {}]);
    const refreshed = await refreshLibrariesForModules(
      deps({
        servers: [plexServerRow(), jellyfinServerRow()],
        libraries: [
          libraryRow({ id: 'lib-movies', externalId: 'px-movies', moduleId: 'movies' }),
          libraryRow({ id: 'lib-tv', externalId: 'px-tv', moduleId: 'tv' }),
          libraryRow({
            id: 'lib-music',
            mediaServerId: 'server-jellyfin',
            externalId: 'jf-music',
            moduleId: 'music',
          }),
          libraryRow({
            id: 'lib-books',
            mediaServerId: 'server-jellyfin',
            externalId: 'jf-books',
            moduleId: 'books',
          }),
        ],
        fetchImpl: fn,
      }),
      ['movies', 'music'],
      logger,
    );
    expect(refreshed).toBe(2);
    expect(calls).toEqual([
      {
        url: 'http://plex.local:32400/library/sections/px-movies/refresh',
        method: 'POST',
        headers: { 'X-Plex-Token': 'plex-token' },
      },
      {
        url: 'http://jellyfin.local:8096/Items/jf-music/Refresh?Recursive=true',
        method: 'POST',
        headers: {
          'X-Emby-Token': 'jellyfin-key',
          Authorization:
            'MediaBrowser Client="Mediarr", Device="Mediarr Server", DeviceId="mediarr-server", Version="1.0.0", Token="jellyfin-key"',
        },
      },
    ]);
  });

  it('resolves the token once per media server, no matter how many libraries', async () => {
    const { fn, calls } = fakeFetch([{}, {}]);
    const lookups: string[] = [];
    const plex = plexServerRow();
    const refreshed = await refreshLibrariesForModules(
      deps({
        libraries: [
          libraryRow({ id: 'lib-movies', externalId: 'px-movies', moduleId: 'movies' }),
          libraryRow({ id: 'lib-tv', externalId: 'px-tv', moduleId: 'tv' }),
        ],
        fetchImpl: fn,
        mediaServerStore: {
          getById: async (id: string) => {
            lookups.push(id);
            return plex;
          },
        },
      }),
      ['movies', 'tv'],
      logger,
    );
    expect(refreshed).toBe(2);
    expect(lookups).toEqual(['server-plex']);
    expect(calls.map((call) => call.url)).toEqual([
      'http://plex.local:32400/library/sections/px-movies/refresh',
      'http://plex.local:32400/library/sections/px-tv/refresh',
    ]);
  });

  it('keeps scanning after one library fails — the failure is logged, not fatal', async () => {
    const { fn, calls } = fakeFetch([{ error: new TypeError('fetch failed') }, {}]);
    const refreshed = await refreshLibrariesForModules(
      deps({
        servers: [plexServerRow()],
        libraries: [
          libraryRow({ id: 'lib-movies', externalId: 'px-movies', moduleId: 'movies' }),
          libraryRow({ id: 'lib-tv', externalId: 'px-tv', moduleId: 'tv' }),
        ],
        fetchImpl: fn,
      }),
      ['movies', 'tv'],
      logger,
    );
    expect(refreshed).toBe(1);
    expect(calls).toHaveLength(2);
    expect(logger.warn).toHaveBeenCalledWith(
      { libraryId: 'lib-movies', code: 'unreachable' },
      'Library scan request failed',
    );
  });

  it('skips libraries whose media server is gone from the store', async () => {
    const { fn, calls } = fakeFetch([]);
    const refreshed = await refreshLibrariesForModules(
      deps({
        libraries: [
          libraryRow({ id: 'lib-movies', mediaServerId: 'server-gone', moduleId: 'movies' }),
        ],
        fetchImpl: fn,
      }),
      ['movies'],
      logger,
    );
    expect(refreshed).toBe(0);
    expect(calls).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(
      { serverId: 'server-gone' },
      'Library scan skipped: media server not found',
    );
  });

  it('a server with a missing credential skips only its own libraries', async () => {
    const { fn, calls } = fakeFetch([{}]);
    const refreshed = await refreshLibrariesForModules(
      deps({
        servers: [plexServerRow({ credential: null }), jellyfinServerRow()],
        libraries: [
          libraryRow({ id: 'lib-movies', externalId: 'px-movies', moduleId: 'movies' }),
          libraryRow({
            id: 'lib-music',
            mediaServerId: 'server-jellyfin',
            externalId: 'jf-music',
            moduleId: 'music',
          }),
        ],
        fetchImpl: fn,
      }),
      ['movies', 'music'],
      logger,
    );
    expect(refreshed).toBe(1);
    expect(calls).toEqual([
      expect.objectContaining({ url: 'http://jellyfin.local:8096/Items/jf-music/Refresh?Recursive=true' }),
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      { serverId: 'server-plex', code: 'credential_required' },
      'Library scan skipped: credential resolution failed',
    );
  });

  it('a missing credential key refuses every scan', async () => {
    const { fn, calls } = fakeFetch([]);
    const refreshed = await refreshLibrariesForModules(
      deps({
        servers: [plexServerRow()],
        libraries: [libraryRow({ id: 'lib-movies', externalId: 'px-movies', moduleId: 'movies' })],
        fetchImpl: fn,
        credentialKey: undefined,
      }),
      ['movies'],
      logger,
    );
    expect(refreshed).toBe(0);
    expect(calls).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(
      { serverId: 'server-plex', code: 'credential_key_required' },
      'Library scan skipped: credential resolution failed',
    );
  });

  it('requests nothing when no library belongs to the modules', async () => {
    const { fn, calls } = fakeFetch([]);
    const refreshed = await refreshLibrariesForModules(
      deps({
        servers: [plexServerRow()],
        libraries: [libraryRow({ id: 'lib-movies', moduleId: 'movies' })],
        fetchImpl: fn,
      }),
      ['books'],
      logger,
    );
    expect(refreshed).toBe(0);
    expect(calls).toHaveLength(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('ignores libraries without a module mapping', async () => {
    const { fn, calls } = fakeFetch([]);
    const refreshed = await refreshLibrariesForModules(
      deps({
        servers: [plexServerRow()],
        libraries: [
          libraryRow({ id: 'lib-unmapped', externalId: 'px-1', moduleId: null }),
        ],
        fetchImpl: fn,
      }),
      ['movies', 'tv', 'music', 'books'],
      logger,
    );
    expect(refreshed).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe('createPostImportSync (#294)', () => {
  const modules: RootFolderModule[] = ['movies'];

  it('requests the scans, then enqueues the delayed re-sync', async () => {
    const { fn, calls } = fakeFetch([{}]);
    const enqueue = vi.fn(async () => ({}));
    await createPostImportSync(
      deps({
        servers: [plexServerRow()],
        libraries: [libraryRow({ id: 'lib-movies', externalId: 'px-movies', moduleId: 'movies' })],
        fetchImpl: fn,
      }),
      enqueue,
      logger,
    )(modules);
    expect(calls).toHaveLength(1);
    expect(enqueue).toHaveBeenCalledOnce();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('an enqueue failure degrades to the daily sweep without throwing', async () => {
    const { fn, calls } = fakeFetch([{}]);
    const enqueue = vi.fn(async () => {
      throw new Error('redis down');
    });
    await expect(
      createPostImportSync(
        deps({
          servers: [plexServerRow()],
          libraries: [
            libraryRow({ id: 'lib-movies', externalId: 'px-movies', moduleId: 'movies' }),
          ],
          fetchImpl: fn,
        }),
        enqueue,
        logger,
      )(modules),
    ).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(
      { code: 'enqueue_failed' },
      'Post-import sync re-schedule failed',
    );
  });

  it('a failing scan leg still enqueues the re-sync', async () => {
    const enqueue = vi.fn(async () => ({}));
    await expect(
      createPostImportSync(
        deps({
          libraryStore: {
            listLibraries: async () => {
              throw new Error('db down');
            },
          },
        }),
        enqueue,
        logger,
      )(modules),
    ).resolves.toBeUndefined();
    expect(enqueue).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith(
      { code: 'internal_error' },
      'Post-import library scan requests failed',
    );
  });
});