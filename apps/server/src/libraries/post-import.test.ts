/**
 * Post-import catch-up tests (#294): requestLibraryScans asks only for the
 * targeted libraries — one token resolution per media server, per-library
 * failure isolation — and runLibraryScan queues the re-sync and fails the
 * job for whatever a server did not take, so the queue retries it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../lib/crypto.js';
import type { HttpFetch } from '../media-servers/clients.js';
import type { MediaServerRow } from '../media-servers/store.js';
import {
  requestLibraryScans,
  runLibraryScan,
  type LibraryScanDeps,
  type LibraryScanJobData,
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

function deps(input: DepsInput): LibraryScanDeps {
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

describe('requestLibraryScans (#294)', () => {
  it('requests scans only for the placed modules\' libraries, per server type', async () => {
    const { fn, calls } = fakeFetch([{}, {}]);
    const result = await requestLibraryScans(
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
      { moduleIds: ['movies', 'music'] },
      logger,
    );
    expect(result.requested).toBe(2);
    expect(calls).toEqual([
      {
        url: 'http://plex.local:32400/library/sections/px-movies/refresh',
        method: 'POST',
        headers: { 'X-Plex-Token': 'plex-token' },
      },
      {
        url: 'http://jellyfin.local:8096/Items/jf-music/Refresh?Recursive=true&metadataRefreshMode=Default&imageRefreshMode=Default',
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
    const result = await requestLibraryScans(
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
      { moduleIds: ['movies', 'tv'] },
      logger,
    );
    expect(result.requested).toBe(2);
    expect(lookups).toEqual(['server-plex']);
    expect(calls.map((call) => call.url)).toEqual([
      'http://plex.local:32400/library/sections/px-movies/refresh',
      'http://plex.local:32400/library/sections/px-tv/refresh',
    ]);
  });

  it('keeps scanning after one library fails — the failure is logged, not fatal', async () => {
    const { fn, calls } = fakeFetch([{ error: new TypeError('fetch failed') }, {}]);
    const result = await requestLibraryScans(
      deps({
        servers: [plexServerRow()],
        libraries: [
          libraryRow({ id: 'lib-movies', externalId: 'px-movies', moduleId: 'movies' }),
          libraryRow({ id: 'lib-tv', externalId: 'px-tv', moduleId: 'tv' }),
        ],
        fetchImpl: fn,
      }),
      { moduleIds: ['movies', 'tv'] },
      logger,
    );
    expect(result).toEqual({ requested: 1, failedLibraryIds: ['lib-movies'] });
    expect(calls).toHaveLength(2);
    expect(logger.warn).toHaveBeenCalledWith(
      { libraryId: 'lib-movies', code: 'unreachable' },
      'Library scan request failed',
    );
  });

  it('skips libraries whose media server is gone from the store', async () => {
    const { fn, calls } = fakeFetch([]);
    const result = await requestLibraryScans(
      deps({
        libraries: [
          libraryRow({ id: 'lib-movies', mediaServerId: 'server-gone', moduleId: 'movies' }),
        ],
        fetchImpl: fn,
      }),
      { moduleIds: ['movies'] },
      logger,
    );
    expect(result.requested).toBe(0);
    expect(calls).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(
      { serverId: 'server-gone' },
      'Library scan skipped: media server not found',
    );
  });

  it('a server with a missing credential skips only its own libraries', async () => {
    const { fn, calls } = fakeFetch([{}]);
    const result = await requestLibraryScans(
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
      { moduleIds: ['movies', 'music'] },
      logger,
    );
    // Not a failure to retry: only an admin can supply the credential.
    expect(result).toEqual({ requested: 1, failedLibraryIds: [] });
    expect(calls).toEqual([
      expect.objectContaining({ url: 'http://jellyfin.local:8096/Items/jf-music/Refresh?Recursive=true&metadataRefreshMode=Default&imageRefreshMode=Default' }),
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      { serverId: 'server-plex', code: 'credential_required' },
      'Library scan skipped: credential resolution failed',
    );
  });

  it('a missing credential key refuses every scan', async () => {
    const { fn, calls } = fakeFetch([]);
    const result = await requestLibraryScans(
      deps({
        servers: [plexServerRow()],
        libraries: [libraryRow({ id: 'lib-movies', externalId: 'px-movies', moduleId: 'movies' })],
        fetchImpl: fn,
        credentialKey: undefined,
      }),
      { moduleIds: ['movies'] },
      logger,
    );
    expect(result.requested).toBe(0);
    expect(calls).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(
      { serverId: 'server-plex', code: 'credential_key_required' },
      'Library scan skipped: credential resolution failed',
    );
  });

  it('requests nothing when no library belongs to the modules', async () => {
    const { fn, calls } = fakeFetch([]);
    const result = await requestLibraryScans(
      deps({
        servers: [plexServerRow()],
        libraries: [libraryRow({ id: 'lib-movies', moduleId: 'movies' })],
        fetchImpl: fn,
      }),
      { moduleIds: ['books'] },
      logger,
    );
    expect(result.requested).toBe(0);
    expect(calls).toHaveLength(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('ignores libraries without a module mapping', async () => {
    const { fn, calls } = fakeFetch([]);
    const result = await requestLibraryScans(
      deps({
        servers: [plexServerRow()],
        libraries: [
          libraryRow({ id: 'lib-unmapped', externalId: 'px-1', moduleId: null }),
        ],
        fetchImpl: fn,
      }),
      { moduleIds: ['movies', 'tv', 'music', 'books'] },
      logger,
    );
    expect(result.requested).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe('runLibraryScan (#294)', () => {
  const LIB_MOVIES = '11111111-1111-4111-8111-111111111111';
  const LIB_MUSIC = '22222222-2222-4222-8222-222222222222';

  /** A job as BullMQ hands it over: updateData is what the next attempt reads. */
  function fakeJob(data: unknown) {
    const job = {
      data,
      async updateData(next: LibraryScanJobData) {
        job.data = next;
      },
    };
    return job;
  }

  function twoServers(fetchImpl: HttpFetch): LibraryScanDeps {
    return deps({
      servers: [plexServerRow(), jellyfinServerRow()],
      libraries: [
        libraryRow({ id: LIB_MOVIES, externalId: 'px-movies', moduleId: 'movies' }),
        libraryRow({
          id: LIB_MUSIC,
          mediaServerId: 'server-jellyfin',
          externalId: 'jf-music',
          moduleId: 'music',
        }),
      ],
      fetchImpl,
    });
  }

  it('requests the scans, then queues the delayed re-sync', async () => {
    const { fn, calls } = fakeFetch([{}, {}]);
    const enqueue = vi.fn(async () => ({}));
    const result = await runLibraryScan(
      fakeJob({ moduleIds: ['movies', 'music'] }),
      twoServers(fn),
      enqueue,
      logger,
    );
    expect(result).toEqual({ requested: 2, failedLibraryIds: [] });
    expect(calls).toHaveLength(2);
    expect(enqueue).toHaveBeenCalledOnce();
  });

  it('asks again only the server that was down, and syncs after it answered', async () => {
    const { fn, calls } = fakeFetch([{}, { error: new TypeError('fetch failed') }, {}]);
    const enqueue = vi.fn(async () => ({}));
    const job = fakeJob({ moduleIds: ['movies', 'music'] });

    await expect(runLibraryScan(job, twoServers(fn), enqueue, logger)).rejects.toMatchObject({
      code: 'library_scan_incomplete',
    });
    // The server that did answer gets its sync without waiting for the other.
    expect(enqueue).toHaveBeenCalledOnce();
    expect(job.data).toEqual({ libraryIds: [LIB_MUSIC] });

    const retried = await runLibraryScan(job, twoServers(fn), enqueue, logger);
    expect(retried).toEqual({ requested: 1, failedLibraryIds: [] });
    expect(calls.map((call) => call.url.split('?')[0])).toEqual([
      'http://plex.local:32400/library/sections/px-movies/refresh',
      'http://jellyfin.local:8096/Items/jf-music/Refresh',
      'http://jellyfin.local:8096/Items/jf-music/Refresh',
    ]);
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it('queues no re-sync while no server has taken a request', async () => {
    const { fn } = fakeFetch([{ status: 503 }]);
    const enqueue = vi.fn(async () => ({}));
    await expect(
      runLibraryScan(fakeJob({ moduleIds: ['movies'] }), twoServers(fn), enqueue, logger),
    ).rejects.toMatchObject({ code: 'library_scan_incomplete' });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('fails the job when the store or the queue is down, so it is retried', async () => {
    const broken = deps({
      libraryStore: {
        listLibraries: async () => {
          throw new Error('db down');
        },
      },
    });
    await expect(
      runLibraryScan(fakeJob({ moduleIds: ['movies'] }), broken, vi.fn(), logger),
    ).rejects.toThrow('db down');

    const { fn } = fakeFetch([{}]);
    const job = fakeJob({ moduleIds: ['movies'] });
    await expect(
      runLibraryScan(
        job,
        twoServers(fn),
        async () => {
          throw new Error('redis down');
        },
        logger,
      ),
    ).rejects.toThrow('redis down');
    expect(job.data).toEqual({ moduleIds: ['movies'] });
  });

  it('refuses a payload it does not know', async () => {
    for (const data of [{}, { moduleIds: [] }, { moduleIds: ['games'] }, { libraryIds: ['x'] }]) {
      await expect(
        runLibraryScan(fakeJob(data), deps({}), vi.fn(), logger),
      ).rejects.toMatchObject({ code: 'invalid_library_scan_job_payload' });
    }
  });
});
