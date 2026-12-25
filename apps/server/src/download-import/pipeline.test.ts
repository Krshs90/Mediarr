import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DownloadClientDto,
  DownloadImportSettings,
  RemotePathMapping,
  RootFolderModule,
  TorrentDto,
} from '@mediarr/shared';
import type { DownloadClientFile } from '../download-clients/clients.js';
import type { DownloadGrabRow, DownloadGrabStore } from '../grabs/store.js';
import type { RootFolderRow } from '../root-folders/store.js';
import type { BookGrabScope, MusicGrabScope } from './attribution.js';
import { IO_ERROR_RETRY_MS, STALE_GRAB_MS } from './failures.js';
import type { FsOps } from './fsops.js';
import { createImportLock } from './lock.js';
import type { DownloadImportDeps, DownloadImportSweepSummary } from './pipeline.js';
import { retryDownloadImport, runDownloadImport } from './pipeline.js';
import type { DownloadImportSettingsStore } from './settings.js';
import type { DownloadImportRow, DownloadImportStore } from './store.js';

/**
 * The download→library pipeline (#32) end to end: an in-memory fake
 * filesystem (inodes, errno injection for EXDEV/io_error/chmod faults),
 * fake stores and client service — no Postgres, no Redis, no real files.
 * Every branch of the sweep is covered: placement modes, the cross-device
 * copy, every static failure reason, retries, idempotent re-runs, duplicate
 * skips, per-client isolation, and the sync-enqueue contract.
 */

interface FakeEntry {
  inode: number;
  size: number;
  isDirectory: boolean;
  mode: number;
}

interface FakeFsKnobs {
  links: number;
  moves: number;
  copies: number;
  chmods: Array<{ path: string; mode: number }>;
  /** Set to make every link() fail with this errno code (no-hardlink filesystems). */
  linkFailCode: string | null;
  /** When true, each top-level directory is its own filesystem: link() and rename() across them fail with EXDEV. */
  crossDevice: boolean;
  /** copy() fails with this code after writing a partial target (a full disk). */
  copyFailCode: string | null;
  /** link() fails with EIO for these source paths (inner io_error path). */
  failLinkSources: Set<string>;
  /** stat() fails with EIO for these paths. */
  failStatPaths: Set<string>;
  /** When true, every chmod() fails (best-effort permissions path). */
  failChmod: boolean;
}

interface FakeFs extends FsOps {
  entries: Map<string, FakeEntry>;
  knobs: FakeFsKnobs;
  addDir(path: string): void;
  addFile(path: string, size: number): void;
  get(path: string): FakeEntry | undefined;
}

function createFakeFs(): FakeFs {
  const entries = new Map<string, FakeEntry>();
  const knobs: FakeFsKnobs = {
    links: 0,
    moves: 0,
    copies: 0,
    chmods: [],
    linkFailCode: null,
    crossDevice: false,
    copyFailCode: null,
    failLinkSources: new Set(),
    failStatPaths: new Set(),
    failChmod: false,
  };
  let nextInode = 1000;

  function errno(code: string): Error {
    return Object.assign(new Error(`fake fs: ${code}`), { code });
  }

  function assertSameDevice(from: string, to: string): void {
    if (knobs.crossDevice && from.split('/')[1] !== to.split('/')[1]) {
      throw errno('EXDEV');
    }
  }

  /** Creates path and any missing parents as directories (mkdir -p). */
  function ensureDir(path: string): void {
    let current = '';
    for (const part of path.split('/')) {
      if (part === '') {
        continue;
      }
      current += `/${part}`;
      const existing = entries.get(current);
      if (existing === undefined) {
        entries.set(current, { inode: nextInode++, size: 0, isDirectory: true, mode: 0o755 });
      } else if (!existing.isDirectory) {
        throw errno('ENOTDIR');
      }
    }
  }

  return {
    entries,
    knobs,
    addDir(path) {
      ensureDir(path);
    },
    addFile(path, size) {
      const parent = path.slice(0, path.lastIndexOf('/'));
      if (parent !== '') {
        ensureDir(parent);
      }
      entries.set(path, { inode: nextInode++, size, isDirectory: false, mode: 0o644 });
    },
    get(path) {
      return entries.get(path);
    },
    async mkdir(path) {
      const existing = entries.get(path);
      if (existing !== undefined) {
        if (!existing.isDirectory) {
          throw errno('EEXIST');
        }
        return;
      }
      ensureDir(path);
    },
    async stat(path) {
      if (knobs.failStatPaths.has(path)) {
        throw errno('EIO');
      }
      const entry = entries.get(path);
      return entry === undefined ? null : { size: entry.size, isDirectory: entry.isDirectory };
    },
    async link(from, to) {
      if (knobs.linkFailCode !== null) {
        throw errno(knobs.linkFailCode);
      }
      assertSameDevice(from, to);
      if (knobs.failLinkSources.has(from)) {
        throw errno('EIO');
      }
      const source = entries.get(from);
      if (source === undefined) {
        throw errno('ENOENT');
      }
      if (entries.has(to)) {
        throw errno('EEXIST');
      }
      entries.set(to, { ...source });
      knobs.links += 1;
    },
    async rename(from, to) {
      assertSameDevice(from, to);
      const source = entries.get(from);
      if (source === undefined) {
        throw errno('ENOENT');
      }
      entries.delete(from);
      entries.set(to, source);
      knobs.moves += 1;
    },
    async copy(from, to) {
      const source = entries.get(from);
      if (source === undefined) {
        throw errno('ENOENT');
      }
      const failed = knobs.copyFailCode;
      entries.set(to, { ...source, inode: nextInode++, size: failed === null ? source.size : 1 });
      if (failed !== null) {
        throw errno(failed);
      }
      knobs.copies += 1;
    },
    async remove(path) {
      entries.delete(path);
    },
    async chmod(path, mode) {
      if (knobs.failChmod) {
        throw errno('EPERM');
      }
      const entry = entries.get(path);
      if (entry === undefined) {
        throw errno('ENOENT');
      }
      entry.mode = mode;
      knobs.chmods.push({ path, mode });
    },
  };
}

function fakeClientDto(id: string, remotePathMappings: RemotePathMapping[] = []): DownloadClientDto {
  return {
    id,
    name: `client-${id}`,
    type: 'transmission',
    url: 'http://localhost:9091',
    username: null,
    createdAt: '2026-12-18T00:00:00.000Z',
    health: null,
    seedRatioLimit: null,
    seedLimitMinutes: null,
    remotePathMappings,
  };
}

function torrent(overrides: Partial<TorrentDto> & { id: string }): TorrentDto {
  return {
    name: `torrent-${overrides.id}`,
    status: 'seeding',
    progress: 1,
    downloadPath: null,
    category: null,
    addedAt: null,
    completedAt: null,
    ...overrides,
  };
}

function rootFolder(moduleId: RootFolderModule, path: string): RootFolderRow {
  return {
    id: `rf-${moduleId}`,
    moduleId,
    path,
    createdAt: new Date('2026-01-01T00:00:00Z'),
  };
}

/** A second root folder for the same module — the override target (#29). */
function secondRootFolder(moduleId: RootFolderModule, path: string): RootFolderRow {
  return {
    id: `rf2-${moduleId}`,
    moduleId,
    path,
    // Later than rootFolder's creation date: the fallback rule picks the
    // earliest, so a placed file here proves the override won.
    createdAt: new Date('2026-06-01T00:00:00Z'),
  };
}

function grabRow(overrides: Partial<DownloadGrabRow> & { id: string }): DownloadGrabRow {
  return {
    moduleId: 'tv',
    seriesId: null,
    movieId: null,
    albumId: null,
    bookId: null,
    title: `grab-${overrides.id}`,
    downloadUrl: `magnet:?xt=urn:btih:${'0'.repeat(40)}`,
    guid: null,
    size: null,
    seeders: null,
    category: null,
    clientId: 'c1',
    torrentId: null,
    status: 'sent',
    reason: null,
    rootFolderId: null,
    // Relative to the clock the sweep reads: a fixed date would drift past
    // the stale window and expire (#281).
    createdAt: new Date(Date.now() - 60 * 60 * 1000),
    ...overrides,
  };
}

interface FakeClient {
  id: string;
  torrents: TorrentDto[];
  /**
   * What the client reports as each torrent's files, by torrent id. By
   * default a torrent owns every file under its downloadPath.
   */
  files?: Record<string, DownloadClientFile[]>;
  /** When true, listTorrentFiles throws. */
  fileListFails?: boolean;
  /** When true, listTorrents throws (the unreachable-client path). */
  listFails?: boolean;
  /** The client's remote path mappings (#336); absent = none configured. */
  remotePathMappings?: RemotePathMapping[];
}

interface HarnessOptions {
  settings?: Partial<DownloadImportSettings>;
  clients?: FakeClient[];
  rootFolders?: RootFolderRow[];
  /** Stored naming formats; absent modules fall back to the shared defaults. */
  namingFormats?: Partial<Record<RootFolderModule, string>>;
  /** Pre-existing tracking rows (the untracked filter's input). */
  tracked?: DownloadImportRow[];
  /** Initial grab records (#29): the attribution input. */
  grabs?: DownloadGrabRow[];
  /** Ids of grabs whose item already has its files. */
  filedGrabs?: string[];
  /** The album/book names a grab recorded (#280): what the scope fake answers with. */
  scopes?: { album?: MusicGrabScope | null; book?: BookGrabScope | null };
  /** When true, every grab-scope lookup throws (the degradation path). */
  scopeLookupFails?: boolean;
  insertFails?: boolean;
  syncFails?: boolean;
  /** Recording this torrent's outcome throws (database down mid-sweep). */
  recordFailsFor?: string;
  /** Rows an earlier sweep left with a scan still owed (#294). */
  pendingScanIds?: string[];
}

function createHarness(options: HarnessOptions = {}) {
  const fs = createFakeFs();
  const settings: DownloadImportSettings = {
    mode: 'hardlink',
    fileMode: null,
    ...options.settings,
  };
  const clients = options.clients ?? [];
  const rootFolders = options.rootFolders ?? [];
  const storedFormats = options.namingFormats ?? {};
  const rows = [...(options.tracked ?? [])];
  const scansOwed = new Set(options.pendingScanIds);
  /** Flipped by tests: the queue refuses the scan job, then recovers. */
  const queue = { down: false };

  const importStore: DownloadImportStore = {
    async record({ scanPending, ...row }) {
      if (options.insertFails === true || options.recordFailsFor === row.torrentId) {
        throw new Error('database down');
      }
      const existing = rows.find(
        (candidate) =>
          candidate.clientId === row.clientId && candidate.torrentId === row.torrentId,
      );
      if (existing !== undefined) {
        if (existing.status === 'imported') {
          return null;
        }
        if (scanPending) {
          scansOwed.add(existing.id);
        }
        return Object.assign(existing, row, { createdAt: new Date() });
      }
      const created: DownloadImportRow = {
        ...row,
        id: `row-${rows.length + 1}`,
        createdAt: new Date(),
      };
      rows.push(created);
      if (scanPending) {
        scansOwed.add(created.id);
      }
      return created;
    },
    async list(limit) {
      return [...rows].reverse().slice(0, limit);
    },
    async get(id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async trackedTorrents(clientId) {
      return new Map(
        rows.filter((row) => row.clientId === clientId).map((row) => [row.torrentId, { ...row }]),
      );
    },
    async pendingScans() {
      return rows
        .filter((row) => scansOwed.has(row.id))
        .map(({ id, moduleId }) => ({ id, moduleId }));
    },
    async clearPendingScans(ids) {
      ids.forEach((id) => scansOwed.delete(id));
    },
  };

  const settingsStore: DownloadImportSettingsStore = {
    async getSettings() {
      return { ...settings };
    },
    async setMode(mode) {
      settings.mode = mode;
    },
    async setFileMode(fileMode) {
      settings.fileMode = fileMode;
    },
  };

  const clientService = {
    async list(): Promise<DownloadClientDto[]> {
      return clients.map((client) => fakeClientDto(client.id, client.remotePathMappings ?? []));
    },
    async listTorrents(clientId: string): Promise<TorrentDto[]> {
      const client = clients.find((candidate) => candidate.id === clientId);
      if (client === undefined || client.listFails === true) {
        throw new Error('client unreachable');
      }
      return client.torrents;
    },
    async listTorrentFiles(clientId: string, torrentId: string): Promise<DownloadClientFile[]> {
      const client = clients.find((candidate) => candidate.id === clientId);
      if (client === undefined || client.fileListFails === true) {
        throw Object.assign(new Error('client unreachable'), { code: 'timeout' });
      }
      const reported = new Map(Object.entries(client.files ?? {})).get(torrentId);
      if (reported !== undefined) {
        return reported;
      }
      const savePath = client.torrents.find((entry) => entry.id === torrentId)?.downloadPath;
      return [...fs.entries]
        .filter(([path, entry]) => !entry.isDirectory && path.startsWith(`${savePath}/`))
        .map(([path, entry]) => ({
          name: path.slice(`${savePath}/`.length),
          size: entry.size,
          complete: true,
        }));
    },
  };

  // The grab-store fake (#29): mirrors the real store's semantics — the
  // latest grab per client+torrent wins, stamps never touch imported rows.
  const grabs = [...(options.grabs ?? [])];
  const grabStore: Pick<
    DownloadGrabStore,
    | 'listSent'
    | 'setTorrentId'
    | 'findByTorrent'
    | 'stampStatusByTorrent'
    | 'expireSentGrabs'
    | 'grabsWithFiledItem'
    | 'findAlbumScope'
    | 'findBookScope'
  > = {
    async listSent(clientId) {
      return grabs
        .filter((grab) => grab.clientId === clientId && grab.status === 'sent')
        .map(({ id, title, torrentId, createdAt }) => ({ id, title, torrentId, createdAt }));
    },
    async expireSentGrabs(ids, reason) {
      let changed = 0;
      for (const grab of grabs) {
        if (ids.includes(grab.id) && grab.status === 'sent') {
          grab.status = 'failed';
          grab.reason = reason;
          changed += 1;
        }
      }
      return changed;
    },
    async setTorrentId(id, torrentId) {
      const grab = grabs.find((entry) => entry.id === id && entry.status === 'sent');
      if (grab !== undefined) {
        grab.torrentId = torrentId;
      }
    },
    async grabsWithFiledItem(ids) {
      return new Set(ids.filter((id) => options.filedGrabs?.includes(id)));
    },
    async findByTorrent(clientId, torrentId) {
      const matches = grabs.filter(
        (grab) => grab.clientId === clientId && grab.torrentId === torrentId,
      );
      if (matches.length === 0) {
        return null;
      }
      return matches.reduce((latest, grab) => (grab.createdAt > latest.createdAt ? grab : latest));
    },
    async findAlbumScope() {
      if (options.scopeLookupFails === true) {
        throw new Error('database down');
      }
      return options.scopes?.album ?? null;
    },
    async findBookScope() {
      if (options.scopeLookupFails === true) {
        throw new Error('database down');
      }
      return options.scopes?.book ?? null;
    },
    async stampStatusByTorrent(clientId, torrentId, status, reason) {
      let changed = 0;
      for (const grab of grabs) {
        if (
          grab.clientId === clientId &&
          grab.torrentId === torrentId &&
          grab.status !== 'imported'
        ) {
          grab.status = status;
          grab.reason = reason;
          changed += 1;
        }
      }
      return changed;
    },
  };

  let syncCalls = 0;
  const scanCalls: RootFolderModule[][] = [];
  const deps: DownloadImportDeps = {
    clientService,
    importStore,
    settingsStore,
    grabStore,
    importLock: createImportLock(),
    rootFolderStore: {
      async list() {
        return rootFolders;
      },
    },
    namingFormats: {
      tv: async () => storedFormats.tv ?? null,
      movies: async () => storedFormats.movies ?? null,
      music: async () => storedFormats.music ?? null,
      books: async () => storedFormats.books ?? null,
    },
    fsOps: fs,
    async enqueueModuleSync() {
      syncCalls += 1;
      if (options.syncFails === true) {
        throw new Error('queue down');
      }
      return `sync-job-${syncCalls}`;
    },
    async enqueueLibraryScan(moduleIds) {
      if (queue.down) {
        throw new Error('queue down');
      }
      scanCalls.push(moduleIds);
    },
  };

  const logger = { warn: vi.fn(), error: vi.fn() };

  return {
    fs,
    deps,
    logger,
    rows,
    grabs,
    scanCalls,
    scansOwed,
    queue,
    get syncCalls(): number {
      return syncCalls;
    },
    run(): Promise<DownloadImportSweepSummary> {
      return runDownloadImport(deps, logger);
    },
  };
}

function tvHarness(
  options: HarnessOptions & Pick<FakeClient, 'files' | 'fileListFails' | 'remotePathMappings'> = {},
): ReturnType<typeof createHarness> {
  const { files, fileListFails, remotePathMappings, ...harnessOptions } = options;
  return createHarness({
    clients: [
      {
        id: 'c1',
        torrents: [
          torrent({ id: 't1', category: 'tv', downloadPath: '/dl' }),
        ],
        ...(files === undefined ? {} : { files }),
        ...(fileListFails === undefined ? {} : { fileListFails }),
        ...(remotePathMappings === undefined ? {} : { remotePathMappings }),
      },
    ],
    rootFolders: [rootFolder('tv', '/library')],
    ...harnessOptions,
  });
}

describe('runDownloadImport — placement', () => {
  it('hardlinks by default: the file lands in the entity layout and stays in the client', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    const summary = await harness.run();

    expect(summary).toEqual({
      clients: 1,
      checked: 1,
      imported: 1,
      failed: 0,
      filesImported: 1,
      filesSkipped: 0,
      grabsExpired: 0,
      syncEnqueued: true,
      refreshScheduled: true,
    });
    const target = '/library/Show/Season 01/Show - S01E02.mkv';
    expect(harness.fs.get(target)?.size).toBe(2048);
    // Hardlink: the download-side copy survives — seeding continues.
    expect(harness.fs.get('/dl/Show.S01E02.1080p.mkv')).toBeDefined();
    expect(harness.fs.get(target)?.inode).toBe(harness.fs.get('/dl/Show.S01E02.1080p.mkv')?.inode);
    expect(harness.fs.knobs.links).toBe(1);
    expect(harness.fs.knobs.moves).toBe(0);
    expect(harness.rows).toHaveLength(1);
    expect(harness.rows[0]).toMatchObject({
      clientId: 'c1',
      torrentId: 't1',
      moduleId: 'tv',
      status: 'imported',
      reason: null,
      filesImported: 1,
      filesSkipped: 0,
    });
    expect(harness.syncCalls).toBe(1);
  });

  it('move mode relocates the file instead', async () => {
    const harness = createHarness({
      settings: { mode: 'move' },
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'tv', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('tv', '/library')],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    const target = '/library/Show/Season 01/Show - S01E02.mkv';
    expect(harness.fs.get(target)?.size).toBe(2048);
    // Move: the download-side copy is gone — the client loses the file.
    expect(harness.fs.get('/dl/Show.S01E02.1080p.mkv')).toBeUndefined();
    expect(harness.fs.knobs.moves).toBe(1);
    expect(harness.fs.knobs.links).toBe(0);
  });

  /** The files (not directories) under a path. */
  function filesUnder(harness: ReturnType<typeof createHarness>, prefix: string): string[] {
    return [...harness.fs.entries]
      .filter(([path, entry]) => path.startsWith(prefix) && !entry.isDirectory)
      .map(([path]) => path);
  }

  it.each([
    ['the library is on another filesystem', { crossDevice: true }],
    ['the filesystem has no hardlinks', { linkFailCode: 'EPERM' }],
  ])('copies and keeps the download when %s', async (_label, knobs) => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    Object.assign(harness.fs.knobs, knobs);

    const summary = await harness.run();

    expect(summary).toMatchObject({ imported: 1, filesImported: 1 });
    const target = '/library/Show/Season 01/Show - S01E02.mkv';
    expect(harness.fs.get(target)?.size).toBe(2048);
    // Still there to seed, and no temporary name left behind.
    expect(harness.fs.get('/dl/Show.S01E02.1080p.mkv')).toBeDefined();
    expect(filesUnder(harness, '/library')).toEqual([target]);
  });

  it('move mode copies across filesystems, then removes the download', async () => {
    const harness = tvHarness({ settings: { mode: 'move' } });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    harness.fs.knobs.crossDevice = true;

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    const target = '/library/Show/Season 01/Show - S01E02.mkv';
    expect(harness.fs.get(target)?.size).toBe(2048);
    expect(harness.fs.get('/dl/Show.S01E02.1080p.mkv')).toBeUndefined();
    expect(filesUnder(harness, '/library')).toEqual([target]);
  });

  it('a copy that fails half way leaves nothing in the library and keeps the download', async () => {
    const harness = tvHarness({ settings: { mode: 'move' } });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    harness.fs.knobs.crossDevice = true;
    harness.fs.knobs.copyFailCode = 'ENOSPC';

    const summary = await harness.run();

    expect(summary.failed).toBe(1);
    expect(harness.rows[0]).toMatchObject({ status: 'failed', reason: 'io_error' });
    expect(filesUnder(harness, '/library')).toEqual([]);
    expect(harness.fs.get('/dl/Show.S01E02.1080p.mkv')?.size).toBe(2048);
  });

  it("imports only the torrent's own finished files from a shared folder", async () => {
    const harness = tvHarness({
      files: {
        t1: [
          { name: 'Show.S01E01/Show.S01E01.mkv', size: 1024, complete: true },
          { name: 'Show.S01E01/Show.S01E02.mkv', size: 1024, complete: false },
          { name: '../secret/Show.S01E04.mkv', size: 1024, complete: true },
          { name: '/secret/Show.S01E05.mkv', size: 1024, complete: true },
          // The same escapes as a Windows client would spell them (#388).
          { name: 'Show.S01E01\\..\\..\\secret\\Show.S01E06.mkv', size: 1024, complete: true },
          { name: '\\secret\\Show.S01E07.mkv', size: 1024, complete: true },
          { name: 'C:\\secret\\Show.S01E08.mkv', size: 1024, complete: true },
        ],
      },
    });
    harness.fs.addFile('/dl/Show.S01E01/Show.S01E01.mkv', 1024);
    harness.fs.addFile('/dl/Show.S01E01/Show.S01E02.mkv', 1024);
    // Another torrent's download, still running, in the same folder.
    harness.fs.addFile('/dl/Show.S01E03.mkv', 400);
    harness.fs.addFile('/secret/Show.S01E04.mkv', 1024);
    harness.fs.addFile('/secret/Show.S01E05.mkv', 1024);
    // Present under their literal names, so only the guard keeps them out.
    harness.fs.addFile('/dl/Show.S01E01\\..\\..\\secret\\Show.S01E06.mkv', 1024);
    harness.fs.addFile('/dl/\\secret\\Show.S01E07.mkv', 1024);
    harness.fs.addFile('/dl/C:\\secret\\Show.S01E08.mkv', 1024);

    const summary = await harness.run();

    expect(summary).toMatchObject({ imported: 1, filesImported: 1 });
    expect(filesUnder(harness, '/library')).toEqual([
      '/library/Show/Season 01/Show - S01E01.mkv',
    ]);
  });

  it('gives no verdict when the client cannot list the files, and tries again', async () => {
    const harness = tvHarness({ fileListFails: true });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    const summary = await harness.run();

    expect(summary).toMatchObject({ checked: 1, imported: 0, failed: 0 });
    expect(harness.rows).toHaveLength(0);
    expect(harness.logger.warn).toHaveBeenCalledWith(
      { clientId: 'c1', torrentId: 't1', code: 'timeout' },
      'Torrent file listing failed',
    );
  });

  it('records io_error without touching the library when the download folder is not visible', async () => {
    const harness = tvHarness({
      files: { t1: [{ name: 'Show.S01E01.mkv', size: 1024, complete: true }] },
    });

    await harness.run();

    expect(harness.rows[0]).toMatchObject({ status: 'failed', reason: 'io_error' });
    expect(harness.fs.entries.size).toBe(0);
  });

  it('reports io_error with the files that landed when placement fails mid-torrent', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E01.mkv', 1024);
    harness.fs.addFile('/dl/Show.S01E02.mkv', 1024);
    // EIO is not a fallback code: the second file aborts the torrent.
    harness.fs.knobs.failLinkSources.add('/dl/Show.S01E02.mkv');

    const summary = await harness.run();

    expect(summary).toMatchObject({ checked: 1, failed: 1, filesImported: 1 });
    expect(harness.rows[0]).toMatchObject({
      status: 'failed',
      reason: 'io_error',
      moduleId: 'tv',
      filesImported: 1,
    });
    // The first file landed before the failure — it stays.
    expect(harness.fs.get('/library/Show/Season 01/Show - S01E01.mkv')).toBeDefined();
    expect(harness.logger.error).toHaveBeenCalledWith(
      { clientId: 'c1', torrentId: 't1', reason: 'io_error' },
      'Download import placement failed',
    );
  });

  it('applies the configured file mode to placed files', async () => {
    const harness = createHarness({
      settings: { fileMode: '640' },
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'tv', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('tv', '/library')],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(harness.fs.knobs.chmods).toEqual([
      { path: '/library/Show/Season 01/Show - S01E02.mkv', mode: 0o640 },
    ]);
  });

  it('treats a chmod failure as best-effort — the placement is the outcome', async () => {
    const harness = createHarness({
      settings: { fileMode: '640' },
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'tv', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('tv', '/library')],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    harness.fs.knobs.failChmod = true;

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(harness.rows[0]?.status).toBe('imported');
  });

  it('renders placed files through a stored naming format', async () => {
    const harness = createHarness({
      namingFormats: { tv: '{series} S{season:00}E{episode:00}' },
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'tv', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('tv', '/library')],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    await harness.run();

    expect(harness.fs.get('/library/Show/Season 01/Show S01E02.mkv')).toBeDefined();
  });
});

describe('runDownloadImport — static failure reasons', () => {
  /** Builds a single-client/single-torrent harness; the caller seeds the fs and runs. */
  function failedHarness(
    torrentOverrides: Partial<TorrentDto>,
    options: HarnessOptions = {},
  ): ReturnType<typeof createHarness> {
    return createHarness({
      clients: [
        {
          id: 'c1',
          torrents: [torrent({ id: 't1', category: 'tv', downloadPath: '/dl', ...torrentOverrides })],
        },
      ],
      rootFolders: [rootFolder('tv', '/library')],
      ...options,
    });
  }

  it('records no_category for torrents without a category', async () => {
    const harness = failedHarness({ id: 't1', category: null, downloadPath: '/dl' });

    const summary = await harness.run();

    expect(summary).toMatchObject({ checked: 1, failed: 1 });
    expect(harness.rows[0]).toMatchObject({ status: 'failed', reason: 'no_category', moduleId: null });
  });

  it('records unknown_category for labels the map does not know', async () => {
    const harness = failedHarness({ id: 't1', category: 'random-label', downloadPath: '/dl' });

    const summary = await harness.run();

    expect(summary.failed).toBe(1);
    expect(harness.rows[0]).toMatchObject({ status: 'failed', reason: 'unknown_category', moduleId: null });
  });

  it('records no_save_path when the client does not report the path', async () => {
    const harness = failedHarness({ id: 't1', category: 'tv', downloadPath: null });

    const summary = await harness.run();

    expect(summary.failed).toBe(1);
    expect(harness.rows[0]).toMatchObject({ status: 'failed', reason: 'no_save_path', moduleId: 'tv' });
  });

  it('records no_root_folder when the module has no root folder', async () => {
    const harness = failedHarness({ id: 't1', category: 'tv', downloadPath: '/dl' }, { rootFolders: [] });

    const summary = await harness.run();

    expect(summary.failed).toBe(1);
    expect(harness.rows[0]).toMatchObject({ status: 'failed', reason: 'no_root_folder', moduleId: 'tv' });
  });

  it('records no_files for an empty save path and for subtitle-only saves', async () => {
    const empty = failedHarness({ id: 't1', category: 'tv', downloadPath: '/dl' });
    empty.fs.addDir('/dl');
    const emptySummary = await empty.run();
    expect(emptySummary).toMatchObject({ checked: 1, failed: 1 });
    expect(empty.rows[0]).toMatchObject({ status: 'failed', reason: 'no_files' });

    const subtitles = failedHarness({ id: 't1', category: 'tv', downloadPath: '/dl' });
    subtitles.fs.addFile('/dl/Show.S01E01.en.srt', 5);
    const subtitleSummary = await subtitles.run();
    expect(subtitleSummary).toMatchObject({ checked: 1, failed: 1 });
    expect(subtitles.rows[0]).toMatchObject({ status: 'failed', reason: 'no_files' });
  });

  it('records unparseable when no file in the save path can be attributed', async () => {
    const harness = failedHarness({ id: 't1', category: 'tv', downloadPath: '/dl' });
    harness.fs.addFile('/dl/random.mkv', 1024);

    const summary = await harness.run();

    expect(summary).toMatchObject({ checked: 1, failed: 1 });
    expect(harness.rows[0]).toMatchObject({
      status: 'failed',
      reason: 'unparseable',
      moduleId: 'tv',
      filesImported: 0,
      filesSkipped: 1,
    });
  });

  it('records target_conflict when the target holds a file of a different size', async () => {
    const harness = failedHarness({ id: 't1', category: 'tv', downloadPath: '/dl' });
    harness.fs.addFile('/dl/Show.S01E01.mkv', 1024);
    harness.fs.addFile('/library/Show/Season 01/Show - S01E01.mkv', 999);

    const summary = await harness.run();

    expect(summary).toMatchObject({ checked: 1, failed: 1 });
    expect(harness.rows[0]).toMatchObject({ status: 'failed', reason: 'target_conflict' });
  });

  it('records target_conflict when a directory sits where the file should land', async () => {
    const harness = failedHarness({ id: 't1', category: 'tv', downloadPath: '/dl' });
    harness.fs.addFile('/dl/Show.S01E01.mkv', 1024);
    harness.fs.addDir('/library/Show/Season 01/Show - S01E01.mkv');

    const summary = await harness.run();

    expect(summary).toMatchObject({ checked: 1, failed: 1 });
    expect(harness.rows[0]).toMatchObject({ status: 'failed', reason: 'target_conflict' });
  });

  it('records io_error through the sweep-level safety net and keeps going', async () => {
    const harness = createHarness({
      clients: [
        {
          id: 'c1',
          torrents: [
            // A malformed entry throws before any of importTorrent's own handling.
            torrent({ id: 't1', category: 42 as unknown as string, downloadPath: '/dl' }),
            torrent({ id: 't2', category: 'tv', downloadPath: '/dl2' }),
          ],
        },
      ],
      rootFolders: [rootFolder('tv', '/library')],
    });
    harness.fs.addFile('/dl/Show.S01E01.mkv', 1024);
    harness.fs.addFile('/dl2/Show.S01E02.mkv', 1024);

    const summary = await harness.run();

    expect(summary).toMatchObject({ checked: 2, imported: 1, failed: 1 });
    expect(harness.rows[0]).toMatchObject({
      torrentId: 't1',
      status: 'failed',
      reason: 'io_error',
      moduleId: null,
    });
    expect(harness.rows[1]).toMatchObject({ torrentId: 't2', status: 'imported' });
    expect(harness.logger.error).toHaveBeenCalledWith(
      { clientId: 'c1', torrentId: 't1', code: 'internal_error' },
      'Download import failed',
    );
  });
});

describe('runDownloadImport — skipping and idempotency', () => {
  it('skips an already-placed file of equal size as a duplicate', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E01.mkv', 1024);
    harness.fs.addFile('/library/Show/Season 01/Show - S01E01.mkv', 1024);

    const summary = await harness.run();

    expect(summary).toMatchObject({
      imported: 1,
      filesImported: 0,
      filesSkipped: 1,
      syncEnqueued: false,
    });
    expect(harness.rows[0]).toMatchObject({
      status: 'imported',
      reason: null,
      filesImported: 0,
      filesSkipped: 1,
    });
    expect(harness.syncCalls).toBe(0);
  });

  it('counts a re-run as imported when the torrent also has a file it cannot attribute (#386)', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E01.mkv', 1024);
    harness.fs.addFile('/dl/sample.mkv', 64);
    harness.fs.addFile('/library/Show/Season 01/Show - S01E01.mkv', 1024);

    const summary = await harness.run();

    expect(summary).toMatchObject({ imported: 1, failed: 0, filesImported: 0, filesSkipped: 2 });
    expect(harness.rows[0]).toMatchObject({ status: 'imported', reason: null });
  });

  it('does not re-check torrents that already have a tracking row', async () => {
    const harness = createHarness({
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'tv', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('tv', '/library')],
      tracked: [
        {
          id: 'row-1',
          clientId: 'c1',
          torrentId: 't1',
          name: 'torrent-t1',
          moduleId: 'tv',
          status: 'imported',
          reason: null,
          filesImported: 1,
          filesSkipped: 0,
          createdAt: new Date('2026-12-17T00:00:00Z'),
        },
      ],
    });
    harness.fs.addFile('/dl/Show.S01E01.mkv', 1024);

    const summary = await harness.run();

    expect(summary).toMatchObject({ checked: 0, imported: 0, failed: 0 });
    expect(harness.rows).toHaveLength(1);
    expect(harness.fs.knobs.links).toBe(0);
  });

  it('only considers completed torrents — seeding, full progress, or a completion time', async () => {
    const harness = createHarness({
      clients: [
        {
          id: 'c1',
          torrents: [
            torrent({ id: 't1', category: 'tv', downloadPath: '/dl', status: 'downloading', progress: 0.4 }),
            torrent({ id: 't2', category: 'tv', downloadPath: '/dl2', status: 'seeding', progress: 0 }),
            torrent({ id: 't3', category: 'tv', downloadPath: '/dl3', status: 'downloading', progress: 1 }),
          ],
        },
      ],
      rootFolders: [rootFolder('tv', '/library')],
    });
    harness.fs.addFile('/dl2/Show.S01E02.mkv', 1024);
    harness.fs.addFile('/dl3/Show.S01E03.mkv', 1024);

    const summary = await harness.run();

    // t1 is still downloading and carries no completion signal: skipped.
    expect(summary).toMatchObject({ checked: 2, imported: 2, filesImported: 2 });
    expect(harness.rows.map((row) => row.torrentId)).toEqual(['t2', 't3']);
  });

  it('re-runs idempotently: the second sweep checks nothing and changes nothing', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    const first = await harness.run();
    expect(first.imported).toBe(1);

    const second = await harness.run();

    expect(second).toEqual({
      clients: 1,
      checked: 0,
      imported: 0,
      failed: 0,
      filesImported: 0,
      filesSkipped: 0,
      grabsExpired: 0,
      syncEnqueued: false,
      refreshScheduled: false,
    });
    expect(harness.rows).toHaveLength(1);
    expect(harness.fs.knobs.links).toBe(1);
    expect(harness.fs.get('/library/Show/Season 01/Show - S01E02.mkv')).toBeDefined();
  });
});

describe('runDownloadImport — retries', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T12:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('imports once the missing root folder is added, and stays quiet until then', async () => {
    const rootFolders: RootFolderRow[] = [];
    const harness = tvHarness({ rootFolders, grabs: [grabRow({ id: 'g1', torrentId: 't1' })] });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    expect(await harness.run()).toMatchObject({ checked: 1, failed: 1 });
    expect(harness.grabs[0]).toMatchObject({ status: 'failed', reason: 'no_root_folder' });

    // Another module's folder changes nothing for this torrent.
    rootFolders.push(rootFolder('movies', '/movies'));
    expect(await harness.run()).toMatchObject({ checked: 0 });

    rootFolders.push(rootFolder('tv', '/library'));
    expect(await harness.run()).toMatchObject({ checked: 1, imported: 1 });
    expect(harness.rows).toHaveLength(1);
    expect(harness.rows[0]).toMatchObject({ status: 'imported', reason: null });
    expect(harness.grabs[0]).toMatchObject({ status: 'imported', reason: null });
  });

  it('retries an io_error after the delay, counted from the latest attempt', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E01.mkv', 1024);
    harness.fs.addFile('/dl/Show.S01E02.mkv', 1024);
    harness.fs.knobs.failLinkSources.add('/dl/Show.S01E02.mkv');
    expect(await harness.run()).toMatchObject({ failed: 1, filesImported: 1 });

    vi.advanceTimersByTime(IO_ERROR_RETRY_MS - 1);
    expect(await harness.run()).toMatchObject({ checked: 0 });
    vi.advanceTimersByTime(1);
    expect(await harness.run()).toMatchObject({ checked: 1, failed: 1 });

    harness.fs.knobs.failLinkSources.clear();
    vi.advanceTimersByTime(IO_ERROR_RETRY_MS - 1);
    expect(await harness.run()).toMatchObject({ checked: 0 });
    vi.advanceTimersByTime(1);
    // The file that landed the first time counts as already in place.
    expect(await harness.run()).toMatchObject({ imported: 1, filesImported: 1, filesSkipped: 1 });
  });

  it('finishes a half-moved torrent although the first file has left the download folder', async () => {
    const harness = tvHarness({
      settings: { mode: 'move' },
      files: {
        t1: [
          { name: 'Show.S01E01.mkv', size: 1024, complete: true },
          { name: 'Show.S01E02.mkv', size: 1024, complete: true },
        ],
      },
    });
    harness.fs.addFile('/dl/Show.S01E01.mkv', 1024);
    expect(await harness.run()).toMatchObject({ failed: 1, filesImported: 1 });

    harness.fs.addFile('/dl/Show.S01E02.mkv', 1024);
    vi.advanceTimersByTime(IO_ERROR_RETRY_MS);
    expect(await harness.run()).toMatchObject({ imported: 1, filesImported: 1, filesSkipped: 1 });
  });

  it('does not retry a failure the download itself caused', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/random.mkv', 1024);
    expect(await harness.run()).toMatchObject({ failed: 1 });

    vi.advanceTimersByTime(IO_ERROR_RETRY_MS * 100);
    expect(await harness.run()).toMatchObject({ checked: 0 });
  });
});

describe('runDownloadImport — clients, sync, infrastructure', () => {
  it('isolates an unreachable client: its torrents are never listed, others proceed', async () => {
    const harness = createHarness({
      clients: [
        { id: 'c1', listFails: true, torrents: [torrent({ id: 't1', category: 'tv', downloadPath: '/dl' })] },
        { id: 'c2', torrents: [torrent({ id: 't2', category: 'tv', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('tv', '/library')],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    const summary = await harness.run();

    expect(summary).toMatchObject({ clients: 2, checked: 1, imported: 1 });
    expect(harness.logger.warn).toHaveBeenCalledWith(
      { clientId: 'c1', code: 'internal_error' },
      'Download client listing failed',
    );
    // No rows for the failed client — its torrents stay untracked and
    // retry on the next sweep.
    expect(harness.rows.every((row) => row.clientId === 'c2')).toBe(true);
    expect(harness.rows).toHaveLength(1);
  });

  it('does not enqueue a sync when nothing was placed', async () => {
    const harness = createHarness({
      clients: [{ id: 'c1', torrents: [torrent({ id: 't1', category: null, downloadPath: '/dl' })] }],
      rootFolders: [rootFolder('tv', '/library')],
    });

    const summary = await harness.run();

    expect(summary.failed).toBe(1);
    expect(summary.syncEnqueued).toBe(false);
    expect(harness.syncCalls).toBe(0);
    // The #294 catch-up rides on placements: nothing placed, nothing
    // scheduled.
    expect(summary.refreshScheduled).toBe(false);
    expect(harness.scanCalls).toEqual([]);
  });

  it('survives a failed sync enqueue — the placements still stand', async () => {
    const harness = createHarness({
      syncFails: true,
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'tv', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('tv', '/library')],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    const summary = await harness.run();

    expect(summary).toMatchObject({ imported: 1, filesImported: 1, syncEnqueued: false });
    expect(harness.rows[0]?.status).toBe('imported');
    expect(harness.logger.warn).toHaveBeenCalledWith(
      { code: 'enqueue_failed' },
      'Module sync enqueue after download import failed',
    );
  });

  it('schedules the post-import catch-up for the placed modules (#294)', async () => {
    const harness = createHarness({
      clients: [
        {
          id: 'c1',
          torrents: [
            torrent({ id: 't1', category: 'tv', downloadPath: '/dl' }),
            torrent({ id: 't2', category: 'radarr', downloadPath: '/dl2' }),
          ],
        },
      ],
      rootFolders: [rootFolder('tv', '/library/tv'), rootFolder('movies', '/library/movies')],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    harness.fs.addFile('/dl2/The.Matrix.1999.1080p.BluRay.x264.mkv', 4096);

    const summary = await harness.run();

    expect(summary.refreshScheduled).toBe(true);
    // One schedule per sweep, carrying exactly the modules that got files.
    expect(harness.scanCalls).toEqual([['tv', 'movies']]);
    expect(harness.scansOwed.size).toBe(0);
  });

  it('scans for files placed before a torrent failed (#294)', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E01.mkv', 1024);
    harness.fs.addFile('/dl/Show.S01E02.mkv', 2048);
    // A different file already sits at the second target: a conflict.
    harness.fs.addFile('/library/Show/Season 01/Show - S01E02.mkv', 7);

    const summary = await harness.run();

    expect(summary).toMatchObject({ failed: 1, filesImported: 1, refreshScheduled: true });
    expect(harness.scanCalls).toEqual([['tv']]);
  });

  it('keeps the scan owed while the queue is down, and the next sweep hands it over (#294)', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    harness.queue.down = true;

    const summary = await harness.run();

    // The placement still stands.
    expect(summary).toMatchObject({ imported: 1, syncEnqueued: true, refreshScheduled: false });
    expect(harness.logger.warn).toHaveBeenCalledWith(
      { code: 'schedule_failed' },
      'Post-import library scan scheduling failed',
    );

    harness.queue.down = false;
    const next = await harness.run();

    expect(next).toMatchObject({ checked: 0, refreshScheduled: true });
    expect(harness.scanCalls).toEqual([['tv']]);
  });

  it('hands over the scans of a sweep that aborts half way (#294)', async () => {
    const harness = createHarness({
      recordFailsFor: 't2',
      clients: [
        {
          id: 'c1',
          torrents: [
            torrent({ id: 't1', category: 'tv', downloadPath: '/dl' }),
            torrent({ id: 't2', category: 'radarr', downloadPath: '/dl2' }),
          ],
        },
      ],
      rootFolders: [rootFolder('tv', '/library/tv'), rootFolder('movies', '/library/movies')],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    harness.fs.addFile('/dl2/The.Matrix.1999.1080p.BluRay.x264.mkv', 4096);

    await expect(harness.run()).rejects.toThrow('database down');

    expect(harness.scanCalls).toEqual([['tv']]);
  });

  it('hands over a scan the previous process died owing (#294)', async () => {
    const harness = tvHarness({
      tracked: [trackedRow({ status: 'imported', reason: null, filesImported: 1 })],
      pendingScanIds: ['row-1'],
    });

    const summary = await harness.run();

    expect(summary).toMatchObject({ checked: 0, refreshScheduled: true });
    expect(harness.scanCalls).toEqual([['tv']]);
  });

  it('scans for files an unrecorded attempt had already placed (#294)', async () => {
    // The process died between placing the file and recording the torrent.
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    harness.fs.addFile('/library/Show/Season 01/Show - S01E02.mkv', 2048);

    const summary = await harness.run();

    expect(summary).toMatchObject({ imported: 1, filesImported: 0, refreshScheduled: true });
    expect(harness.scanCalls).toEqual([['tv']]);
  });

  it('propagates an insert failure — infrastructure failures are loud', async () => {
    const harness = createHarness({
      insertFails: true,
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'tv', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('tv', '/library')],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    await expect(harness.run()).rejects.toThrow('database down');
  });
});

describe('runDownloadImport — module coverage', () => {
  it('imports a movie through the radarr alias into the title folder', async () => {
    const harness = createHarness({
      clients: [
        {
          id: 'c1',
          torrents: [
            torrent({ id: 't1', category: 'radarr', downloadPath: '/dl' }),
          ],
        },
      ],
      rootFolders: [rootFolder('movies', '/library')],
    });
    harness.fs.addFile('/dl/The.Matrix.1999.1080p.BluRay.x264.mkv', 4096);

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(harness.fs.get('/library/The Matrix (1999)/The Matrix (1999).mkv')).toBeDefined();
    expect(harness.rows[0]).toMatchObject({ moduleId: 'movies', status: 'imported' });
  });

  it('imports a single-folder music torrent under the artist its folder names', async () => {
    const harness = createHarness({
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'music', downloadPath: '/dl/music' })] },
      ],
      rootFolders: [rootFolder('music', '/library')],
    });
    const folder = '/dl/music/Radiohead - OK Computer (1997) [FLAC]';
    harness.fs.addFile(`${folder}/09 Climbing Up the Walls.flac`, 8192);
    harness.fs.addFile(`${folder}/10 No Surprises.flac`, 4096);

    const summary = await harness.run();

    expect(summary.filesImported).toBe(2);
    const album = '/library/Radiohead/OK Computer (1997)/Radiohead - OK Computer';
    expect(harness.fs.get(`${album} - 09 - Climbing Up the Walls.flac`)).toBeDefined();
    expect(harness.fs.get(`${album} - 10 - No Surprises.flac`)).toBeDefined();
  });

  it('imports a multi-disc torrent under its artist, with same-named tracks on both discs', async () => {
    const harness = createHarness({
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'music', downloadPath: '/dl/music' })] },
      ],
      rootFolders: [rootFolder('music', '/library')],
    });
    const folder = '/dl/music/Pink Floyd - The Wall (1979) [FLAC]';
    harness.fs.addFile(`${folder}/CD1/01 - Intro.flac`, 8192);
    harness.fs.addFile(`${folder}/CD2/01 - Intro.flac`, 4096);

    const summary = await harness.run();

    expect(summary).toMatchObject({ imported: 1, failed: 0, filesImported: 2 });
    const album = '/library/Pink Floyd/The Wall (1979)';
    expect(harness.fs.get(`${album}/CD1/Pink Floyd - The Wall - 01 - Intro.flac`)).toBeDefined();
    expect(harness.fs.get(`${album}/CD2/Pink Floyd - The Wall - 01 - Intro.flac`)).toBeDefined();
  });

  it('keeps the artist folder of a music torrent that carries one', async () => {
    const harness = createHarness({
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'music', downloadPath: '/dl/music' })] },
      ],
      rootFolders: [rootFolder('music', '/library')],
    });
    harness.fs.addFile('/dl/music/Pink Floyd/The Wall - Live/01 - Hey You.flac', 8192);

    await harness.run();

    expect(
      harness.fs.get(
        '/library/Pink Floyd/The Wall - Live/Pink Floyd - The Wall - Live - 01 - Hey You.flac',
      ),
    ).toBeDefined();
  });

  it('imports a music track into the artist/album layout', async () => {
    const harness = createHarness({
      clients: [
        {
          id: 'c1',
          torrents: [
            torrent({ id: 't1', category: 'music', downloadPath: '/dl' }),
          ],
        },
      ],
      rootFolders: [rootFolder('music', '/library')],
    });
    harness.fs.addFile('/dl/Daft Punk - Discovery - 01 - One More Time.flac', 8192);

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(
      harness.fs.get('/library/Daft Punk/Discovery/Daft Punk - Discovery - 01 - One More Time.flac'),
    ).toBeDefined();
    expect(harness.rows[0]).toMatchObject({ moduleId: 'music', status: 'imported' });
  });

  it('imports a book into the author layout', async () => {
    const harness = createHarness({
      clients: [
        {
          id: 'c1',
          torrents: [
            torrent({ id: 't1', category: 'readarr', downloadPath: '/dl' }),
          ],
        },
      ],
      rootFolders: [rootFolder('books', '/library')],
    });
    harness.fs.addFile('/dl/Rick Riordan - The Lost Hero.epub', 512);

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(harness.fs.get('/library/Rick Riordan/Rick Riordan - The Lost Hero.epub')).toBeDefined();
    expect(harness.rows[0]).toMatchObject({ moduleId: 'books', status: 'imported' });
  });

  it('imports multi-file torrents: nested files land, subtitles stay out, unparseables count as skips', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E01.mkv', 1024);
    harness.fs.addFile('/dl/Subs/Show.S01E02.mkv', 2048);
    harness.fs.addFile('/dl/Show.S01E01.en.srt', 5);
    harness.fs.addFile('/dl/random.mkv', 4096);

    const summary = await harness.run();

    expect(summary).toMatchObject({
      imported: 1,
      filesImported: 2,
      filesSkipped: 1,
      syncEnqueued: true,
    });
    expect(harness.fs.get('/library/Show/Season 01/Show - S01E01.mkv')).toBeDefined();
    expect(harness.fs.get('/library/Show/Season 01/Show - S01E02.mkv')).toBeDefined();
    // The subtitle never reaches placement; the unparseable file is
    // skipped and counted — never guessed.
    expect(harness.fs.get('/library/Show/Season 01/random.mkv')).toBeUndefined();
    expect(harness.rows[0]).toMatchObject({ filesImported: 2, filesSkipped: 1 });
  });
});

describe('runDownloadImport — grab attribution (#29)', () => {
  function tvClientHarness(options: {
    rootFolders: RootFolderRow[];
    grabs?: DownloadGrabRow[];
  }): ReturnType<typeof createHarness> {
    return createHarness({
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'tv', downloadPath: '/dl' })] },
      ],
      ...options,
    });
  }

  it('honors the grab root-folder override over the earliest-folder fallback', async () => {
    const harness = tvClientHarness({
      // The override folder is created later: the #32 fallback rule would
      // pick '/library' — the override must win.
      rootFolders: [rootFolder('tv', '/library'), secondRootFolder('tv', '/other')],
      grabs: [grabRow({ id: 'g1', torrentId: 't1', rootFolderId: 'rf2-tv' })],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(harness.fs.get('/other/Show/Season 01/Show - S01E02.mkv')).toBeDefined();
    expect(harness.fs.get('/library/Show/Season 01/Show - S01E02.mkv')).toBeUndefined();
    // The sweep's verdict stamps the grab record.
    expect(harness.grabs[0]).toMatchObject({ status: 'imported', reason: null });
  });

  it('falls back to the earliest folder when the override folder is gone', async () => {
    const harness = tvClientHarness({
      rootFolders: [rootFolder('tv', '/library')],
      // The set-null FK covers deletion; a stale id resolves the same way.
      grabs: [grabRow({ id: 'g1', torrentId: 't1', rootFolderId: 'rf-deleted' })],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(harness.fs.get('/library/Show/Season 01/Show - S01E02.mkv')).toBeDefined();
  });

  it('falls back when the override points at another module folder', async () => {
    const harness = tvClientHarness({
      rootFolders: [rootFolder('tv', '/library'), rootFolder('movies', '/movies')],
      grabs: [grabRow({ id: 'g1', torrentId: 't1', rootFolderId: 'rf-movies' })],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(harness.fs.get('/library/Show/Season 01/Show - S01E02.mkv')).toBeDefined();
    expect(harness.fs.get('/movies/Show/Season 01/Show - S01E02.mkv')).toBeUndefined();
  });

  it('backfills the torrent id by title so a .torrent add attributes to its grab', async () => {
    const harness = tvClientHarness({
      rootFolders: [rootFolder('tv', '/library')],
      // qBittorrent's .torrent add returns no id: the grab waits with a
      // null torrentId until the sweep name-matches it against the client.
      grabs: [grabRow({ id: 'g1', title: 'torrent-t1', torrentId: null })],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(harness.grabs[0]).toMatchObject({ torrentId: 't1', status: 'imported' });
  });

  it('stamps a failed import reason onto the grab', async () => {
    const harness = tvClientHarness({
      rootFolders: [rootFolder('tv', '/library')],
      grabs: [grabRow({ id: 'g1', torrentId: 't1' })],
    });
    // An empty save path: the torrent fails with no_files.
    harness.fs.addDir('/dl');

    const summary = await harness.run();

    expect(summary.failed).toBe(1);
    expect(harness.grabs[0]).toMatchObject({ status: 'failed', reason: 'no_files' });
  });

  it('leaves the import intact when the attribution lookup fails', async () => {
    const harness = tvClientHarness({
      rootFolders: [rootFolder('tv', '/library')],
      grabs: [grabRow({ id: 'g1', torrentId: 't1' })],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    harness.deps.grabStore.findByTorrent = async () => {
      throw new Error('database down');
    };

    const summary = await harness.run();

    // Attribution degrades to the fallback rule; the library outcome holds.
    expect(summary.imported).toBe(1);
    expect(harness.fs.get('/library/Show/Season 01/Show - S01E02.mkv')).toBeDefined();
    expect(harness.logger.warn).toHaveBeenCalledWith(
      { clientId: 'c1', torrentId: 't1', code: 'internal_error' },
      'Grab attribution lookup failed',
    );
  });

  it('logs and continues when the verdict stamp fails', async () => {
    const harness = tvClientHarness({
      rootFolders: [rootFolder('tv', '/library')],
      grabs: [grabRow({ id: 'g1', torrentId: 't1' })],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    harness.deps.grabStore.stampStatusByTorrent = async () => {
      throw new Error('database down');
    };

    const summary = await harness.run();

    // The import outcome is durably recorded regardless of the stamp.
    expect(summary.imported).toBe(1);
    expect(harness.rows[0]).toMatchObject({ status: 'imported' });
    expect(harness.logger.warn).toHaveBeenCalledWith(
      { clientId: 'c1', torrentId: 't1' },
      'Grab status stamp failed',
    );
  });
});

describe('runDownloadImport — grab-scope attribution (#280)', () => {
  it('places a music download under the album the grab recorded', async () => {
    const harness = createHarness({
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'music', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('music', '/library')],
      grabs: [grabRow({ id: 'g1', moduleId: 'music', albumId: 'album-1', torrentId: 't1' })],
      scopes: { album: { artist: 'Radiohead', album: 'OK Computer', albumYear: 1997 } },
    });
    harness.fs.addFile('/dl/Radiohead - OK Computer (1997) [FLAC]/01 - Airbag.flac', 512);

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(
      harness.fs.get(
        '/library/Radiohead/OK Computer (1997)/Radiohead - OK Computer - 01 - Airbag.flac',
      ),
    ).toBeDefined();
    expect(harness.rows[0]).toMatchObject({ moduleId: 'music', status: 'imported' });
  });

  it('lets the recorded album outrank the folder names but keeps the parsed track', async () => {
    const harness = createHarness({
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'music', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('music', '/library')],
      grabs: [grabRow({ id: 'g1', moduleId: 'music', albumId: 'album-1', torrentId: 't1' })],
      scopes: { album: { artist: 'Radiohead', album: 'OK Computer', albumYear: 1997 } },
    });
    harness.fs.addFile('/dl/RH - OKC [FLAC]/09 Climbing Up the Walls.flac', 512);
    harness.fs.addFile('/dl/RH - OKC [FLAC]/10 No Surprises.flac', 256);

    await harness.run();

    const album = '/library/Radiohead/OK Computer (1997)/Radiohead - OK Computer';
    expect(harness.fs.get(`${album} - 09 - Climbing Up the Walls.flac`)).toBeDefined();
    expect(harness.fs.get(`${album} - 10 - No Surprises.flac`)).toBeDefined();
  });

  it('places a flat book download under the author the grab recorded', async () => {
    const harness = createHarness({
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'books', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('books', '/library')],
      grabs: [grabRow({ id: 'g1', moduleId: 'books', bookId: 'book-1', torrentId: 't1' })],
      scopes: { book: { author: 'Frank Herbert', title: 'Dune', bookYear: 1965 } },
    });
    harness.fs.addFile('/dl/Dune (epub)/dune.epub', 512);

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(harness.fs.get('/library/Frank Herbert/Frank Herbert - Dune.epub')).toBeDefined();
    expect(harness.rows[0]).toMatchObject({ moduleId: 'books', status: 'imported' });
  });

  it('skips a flat book download with no grab instead of naming the download directory the author', async () => {
    const harness = createHarness({
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'books', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('books', '/library')],
    });
    harness.fs.addFile('/dl/Dune (epub)/dune.epub', 512);

    const summary = await harness.run();

    expect(summary).toMatchObject({ imported: 0, failed: 1, filesImported: 0 });
    expect(harness.rows[0]?.reason).toBe('unparseable');
    // Nothing landed: the download directory ('dl') is never an author.
    expect(
      [...harness.fs.entries].filter(
        ([path, entry]) => path.startsWith('/library') && !entry.isDirectory,
      ),
    ).toHaveLength(0);
  });

  it('never files a collection under the one book it was grabbed for', async () => {
    const harness = createHarness({
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'books', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('books', '/library')],
      grabs: [grabRow({ id: 'g1', moduleId: 'books', bookId: 'book-1', torrentId: 't1' })],
      scopes: { book: { author: 'Frank Herbert', title: 'Dune', bookYear: 1965 } },
    });
    harness.fs.addFile('/dl/Dune Saga/Frank Herbert - Children of Dune.epub', 300);
    harness.fs.addFile('/dl/Dune Saga/Frank Herbert - Dune.epub', 512);

    const summary = await harness.run();

    expect(summary).toMatchObject({ imported: 1, failed: 0, filesImported: 2 });
    expect(harness.fs.get('/library/Frank Herbert/Frank Herbert - Dune.epub')?.size).toBe(512);
    expect(
      harness.fs.get('/library/Frank Herbert/Frank Herbert - Children of Dune.epub')?.size,
    ).toBe(300);
  });

  it('keeps the recorded book for one book in several formats', async () => {
    const harness = createHarness({
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'books', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('books', '/library')],
      grabs: [grabRow({ id: 'g1', moduleId: 'books', bookId: 'book-1', torrentId: 't1' })],
      scopes: { book: { author: 'Frank Herbert', title: 'Dune', bookYear: 1965 } },
    });
    harness.fs.addFile('/dl/Dune/dune.epub', 512);
    harness.fs.addFile('/dl/Dune/dune.mobi', 600);

    const summary = await harness.run();

    expect(summary).toMatchObject({ imported: 1, filesImported: 2 });
    expect(harness.fs.get('/library/Frank Herbert/Frank Herbert - Dune.epub')).toBeDefined();
    expect(harness.fs.get('/library/Frank Herbert/Frank Herbert - Dune.mobi')).toBeDefined();
  });

  it('never files a discography under the one album it was grabbed for', async () => {
    const harness = createHarness({
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'music', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('music', '/library')],
      grabs: [grabRow({ id: 'g1', moduleId: 'music', albumId: 'album-1', torrentId: 't1' })],
      scopes: { album: { artist: 'Weezer', album: 'Weezer', albumYear: 1994 } },
    });
    harness.fs.addFile('/dl/Weezer/Pinkerton (1996)/01 - Tired of Sex.flac', 300);
    harness.fs.addFile('/dl/Weezer/Weezer (1994)/01 - My Name Is Jonas.flac', 512);

    const summary = await harness.run();

    expect(summary).toMatchObject({ imported: 1, failed: 0, filesImported: 2 });
    expect(
      harness.fs.get('/library/Weezer/Pinkerton (1996)/Weezer - Pinkerton - 01 - Tired of Sex.flac'),
    ).toBeDefined();
    expect(
      harness.fs.get('/library/Weezer/Weezer (1994)/Weezer - Weezer - 01 - My Name Is Jonas.flac'),
    ).toBeDefined();
  });

  it('degrades to folder attribution when the scope lookup fails', async () => {
    const harness = createHarness({
      clients: [
        { id: 'c1', torrents: [torrent({ id: 't1', category: 'music', downloadPath: '/dl' })] },
      ],
      rootFolders: [rootFolder('music', '/library')],
      grabs: [grabRow({ id: 'g1', moduleId: 'music', albumId: 'album-1', torrentId: 't1' })],
      scopeLookupFails: true,
    });
    harness.fs.addFile('/dl/Radiohead - OK Computer - 01 - Airbag.flac', 512);

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(
      harness.fs.get('/library/Radiohead/OK Computer/Radiohead - OK Computer - 01 - Airbag.flac'),
    ).toBeDefined();
    expect(harness.logger.warn).toHaveBeenCalledWith(
      { clientId: 'c1', torrentId: 't1', code: 'internal_error' },
      'Grab album scope lookup failed',
    );
  });
});

describe('runDownloadImport — stale grab expiry (#281)', () => {
  it('fails a sent grab whose torrent left the client', async () => {
    const harness = tvHarness({
      grabs: [grabRow({ id: 'g1', torrentId: 'vanished', status: 'sent' })],
    });

    const summary = await harness.run();

    expect(summary.grabsExpired).toBe(1);
    expect(harness.grabs[0]).toMatchObject({ status: 'failed', reason: 'torrent_gone' });
  });

  it('fails a sent grab that never completed within the stale window', async () => {
    const harness = createHarness({
      clients: [
        {
          id: 'c1',
          // Present but still downloading: the sweep skips it, and the
          // grab's age is the only expiry left.
          torrents: [
            torrent({
              id: 't1',
              category: 'tv',
              status: 'downloading',
              progress: 0.4,
              downloadPath: '/dl',
            }),
          ],
        },
      ],
      rootFolders: [rootFolder('tv', '/library')],
      grabs: [
        grabRow({
          id: 'g1',
          torrentId: 't1',
          status: 'sent',
          createdAt: new Date(Date.now() - STALE_GRAB_MS - 60_000),
        }),
      ],
    });

    const summary = await harness.run();

    expect(summary.checked).toBe(0);
    expect(summary.grabsExpired).toBe(1);
    expect(harness.grabs[0]).toMatchObject({ status: 'failed', reason: 'stale' });
  });

  it('leaves a fresh sent grab whose torrent is still on the client alone', async () => {
    const harness = createHarness({
      clients: [
        {
          id: 'c1',
          torrents: [
            torrent({
              id: 't1',
              category: 'tv',
              status: 'downloading',
              progress: 0.4,
              downloadPath: '/dl',
            }),
          ],
        },
      ],
      rootFolders: [rootFolder('tv', '/library')],
      grabs: [grabRow({ id: 'g1', torrentId: 't1', status: 'sent' })],
    });

    const summary = await harness.run();

    expect(summary.grabsExpired).toBe(0);
    expect(harness.grabs[0]).toMatchObject({ status: 'sent', reason: null });
  });

  it('expires nothing for an unreachable client', async () => {
    const harness = createHarness({
      clients: [{ id: 'c1', torrents: [], listFails: true }],
      rootFolders: [rootFolder('tv', '/library')],
      grabs: [
        grabRow({
          id: 'g1',
          torrentId: 't1',
          status: 'sent',
          createdAt: new Date(Date.now() - STALE_GRAB_MS * 2),
        }),
      ],
    });

    const summary = await harness.run();

    expect(summary.grabsExpired).toBe(0);
    expect(harness.grabs[0]?.status).toBe('sent');
  });

  it('survives a failing grab listing — the import verdicts still land', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    harness.deps.grabStore.listSent = async () => {
      throw new Error('database down');
    };

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(harness.logger.warn).toHaveBeenCalledWith(
      { clientId: 'c1', code: 'internal_error' },
      'Sent grab listing failed',
    );
  });

  it('survives a failing expiry query — the import verdicts still land', async () => {
    const harness = tvHarness({
      grabs: [grabRow({ id: 'g1', torrentId: 'vanished' })],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    harness.deps.grabStore.expireSentGrabs = async () => {
      throw new Error('database down');
    };

    const summary = await harness.run();

    expect(summary.imported).toBe(1);
    expect(harness.logger.warn).toHaveBeenCalledWith(
      { clientId: 'c1', code: 'internal_error' },
      'Stale grab expiry failed',
    );
  });

  it('does not judge a grab made while the sweep was running', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    // The wanted sweep grabs another release while this one is placed: its
    // torrent is on the client, but not in the listing the sweep holds.
    const link = harness.deps.fsOps.link;
    harness.deps.fsOps.link = async (from, to) => {
      harness.grabs.push(grabRow({ id: 'g-new', torrentId: 't-new' }));
      await link(from, to);
    };

    const summary = await harness.run();

    expect(summary).toMatchObject({ imported: 1, grabsExpired: 0 });
    expect(harness.grabs[0]).toMatchObject({ id: 'g-new', status: 'sent', reason: null });
  });

  it('follows a hybrid torrent listed under another id than its magnet', async () => {
    const harness = createHarness({
      clients: [
        {
          id: 'c1',
          torrents: [
            torrent({
              id: 'v2-truncated',
              infoHashV1: 'v1-hash',
              category: 'tv',
              status: 'downloading',
              progress: 0.4,
              downloadPath: '/dl',
            }),
          ],
        },
      ],
      rootFolders: [rootFolder('tv', '/library')],
      grabs: [grabRow({ id: 'g1', torrentId: 'v1-hash' })],
    });

    const summary = await harness.run();

    expect(summary.grabsExpired).toBe(0);
    expect(harness.grabs[0]).toMatchObject({ status: 'sent', torrentId: 'v2-truncated' });
  });

  it.each([
    { status: 'imported', reason: null },
    { status: 'failed', reason: 'target_conflict' },
  ] as const)(
    'gives a repeated grab the verdict its torrent already has ($status)',
    async ({ status, reason }) => {
      const harness = tvHarness({
        tracked: [trackedRow({ status, reason })],
        grabs: [
          grabRow({
            id: 'g1',
            torrentId: 't1',
            createdAt: new Date(Date.now() - STALE_GRAB_MS * 2),
          }),
        ],
      });

      const summary = await harness.run();

      expect(summary).toMatchObject({ checked: 0, grabsExpired: 0 });
      expect(harness.grabs[0]).toMatchObject({ status, reason });
    },
  );

  it('keeps the imported verdict when the torrent has since been removed', async () => {
    const harness = tvHarness({
      tracked: [trackedRow({ torrentId: 'seeded-out', status: 'imported', reason: null })],
      grabs: [grabRow({ id: 'g1', torrentId: 'seeded-out' })],
    });

    await harness.run();

    expect(harness.grabs[0]).toMatchObject({ status: 'imported', reason: null });
  });

  it('does not call an unidentified grab failed when its item has its files', async () => {
    const old = new Date(Date.now() - STALE_GRAB_MS * 2);
    const harness = tvHarness({
      grabs: [
        grabRow({ id: 'filed', createdAt: old }),
        grabRow({ id: 'missing', createdAt: old }),
      ],
      filedGrabs: ['filed'],
    });

    const summary = await harness.run();

    expect(summary.grabsExpired).toBe(1);
    expect(harness.grabs).toMatchObject([
      { id: 'filed', status: 'sent', reason: null },
      { id: 'missing', status: 'failed', reason: 'stale' },
    ]);
  });
});

/** A recorded outcome for torrent t1. */
function trackedRow(overrides: Partial<DownloadImportRow> = {}): DownloadImportRow {
  return {
    id: 'row-1',
    clientId: 'c1',
    torrentId: 't1',
    name: 'torrent-t1',
    moduleId: 'tv',
    status: 'failed',
    reason: 'target_conflict',
    filesImported: 0,
    filesSkipped: 0,
    createdAt: new Date('2026-12-18T00:00:00Z'),
    ...overrides,
  };
}

describe('retryDownloadImport (#281)', () => {
  it('re-runs a failed torrent once its cause is fixed, even for a reason auto-retry never repeats', async () => {
    // target_conflict is not auto-retryable; the manual retry forces the
    // attempt, and the conflict is gone (nothing sits at the target).
    const harness = tvHarness({
      grabs: [
        grabRow({ id: 'g1', torrentId: 't1', status: 'failed', reason: 'target_conflict' }),
      ],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    const row = trackedRow();
    harness.rows.push(row);

    const result = await retryDownloadImport(harness.deps, row, harness.logger);

    expect(result).toEqual({
      kind: 'retried',
      row: expect.objectContaining({ status: 'imported', reason: null, filesImported: 1 }),
    });
    expect(harness.fs.get('/library/Show/Season 01/Show - S01E02.mkv')).toBeDefined();
    // The grab's verdict is stamped exactly like the sweep's.
    expect(harness.grabs[0]).toMatchObject({ status: 'imported', reason: null });
    expect(harness.syncCalls).toBe(1);
  });

  it('schedules the post-import catch-up for files the retry placed (#294)', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    const row = trackedRow();
    harness.rows.push(row);

    const result = await retryDownloadImport(harness.deps, row, harness.logger);

    expect(result).toMatchObject({ kind: 'retried', row: { status: 'imported' } });
    expect(harness.scanCalls).toEqual([['tv']]);
  });

  it('frees the import lock before the scan hand-off (#294)', async () => {
    const harness = tvHarness({ tracked: [trackedRow()] });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    let lockWasFree = false;
    harness.deps.enqueueLibraryScan = async () => {
      const release = harness.deps.importLock.tryAcquire();
      lockWasFree = release !== null;
      release?.();
    };

    await retryDownloadImport(harness.deps, trackedRow(), harness.logger);

    expect(lockWasFree).toBe(true);
  });

  it('answers torrent_gone when the torrent left the client', async () => {
    const harness = tvHarness();
    const row = trackedRow({ torrentId: 'vanished' });

    const result = await retryDownloadImport(harness.deps, row, harness.logger);

    expect(result).toEqual({ kind: 'torrent_gone' });
    expect(harness.rows).toHaveLength(0);
  });

  it('answers client_error when the client cannot be listed', async () => {
    const harness = createHarness({
      clients: [{ id: 'c1', torrents: [torrent({ id: 't1' })], listFails: true }],
      rootFolders: [rootFolder('tv', '/library')],
    });

    const result = await retryDownloadImport(harness.deps, trackedRow(), harness.logger);

    expect(result).toEqual({ kind: 'client_error' });
  });

  it('answers client_error when the file listing fails — nothing is recorded', async () => {
    const harness = tvHarness({ fileListFails: true });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    const row = trackedRow();
    harness.rows.push(row);

    const result = await retryDownloadImport(harness.deps, row, harness.logger);

    expect(result).toEqual({ kind: 'client_error' });
    expect(harness.rows[0]?.status).toBe('failed');
  });

  it('leaves an unfinished torrent alone — nothing is placed or recorded', async () => {
    const harness = createHarness({
      clients: [
        {
          id: 'c1',
          torrents: [
            torrent({
              id: 't1',
              category: 'tv',
              status: 'downloading',
              progress: 0.4,
              completedAt: null,
              downloadPath: '/dl',
            }),
          ],
        },
      ],
      rootFolders: [rootFolder('tv', '/library')],
      tracked: [trackedRow()],
    });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    const result = await retryDownloadImport(harness.deps, trackedRow(), harness.logger);

    expect(result).toEqual({ kind: 'not_completed' });
    expect(harness.fs.get('/library/Show/Season 01/Show - S01E02.mkv')).toBeUndefined();
    expect(harness.rows[0]).toMatchObject({ status: 'failed', reason: 'target_conflict' });
  });

  it('enqueues the module sync for files placed before a failure', async () => {
    const harness = tvHarness({ tracked: [trackedRow()] });
    harness.fs.addFile('/dl/Show.S01E01.mkv', 1024);
    harness.fs.addFile('/dl/Show.S01E02.mkv', 2048);
    harness.fs.addFile('/library/Show/Season 01/Show - S01E02.mkv', 7);

    const result = await retryDownloadImport(harness.deps, trackedRow(), harness.logger);

    expect(result).toMatchObject({
      kind: 'retried',
      row: { status: 'failed', reason: 'target_conflict', filesImported: 1 },
    });
    expect(harness.syncCalls).toBe(1);
  });

  it('refuses to overlap another attempt, and frees the lock when done', async () => {
    const harness = tvHarness({ tracked: [trackedRow()] });
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);

    const [first, second] = await Promise.all([
      retryDownloadImport(harness.deps, trackedRow(), harness.logger),
      retryDownloadImport(harness.deps, trackedRow(), harness.logger),
    ]);

    expect(first).toMatchObject({ kind: 'retried', row: { status: 'imported' } });
    expect(second).toEqual({ kind: 'busy' });
    expect(harness.deps.importLock.tryAcquire()).not.toBeNull();
  });

  it('is refused while the sweep is placing files', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    const link = harness.deps.fsOps.link;
    const results: unknown[] = [];
    harness.deps.fsOps.link = async (from, to) => {
      // Back to the plain link first: a retry that did run must not recurse.
      harness.deps.fsOps.link = link;
      results.push(await retryDownloadImport(harness.deps, trackedRow(), harness.logger));
      await link(from, to);
    };

    const summary = await harness.run();

    expect(results).toEqual([{ kind: 'busy' }]);
    expect(summary.imported).toBe(1);
  });

  it('makes the sweep pass over torrents while a retry holds the lock', async () => {
    const harness = tvHarness();
    harness.fs.addFile('/dl/Show.S01E02.1080p.mkv', 2048);
    const release = harness.deps.importLock.tryAcquire();

    expect(await harness.run()).toMatchObject({ checked: 0, imported: 0 });
    expect(harness.rows).toHaveLength(0);

    release?.();
    expect(await harness.run()).toMatchObject({ checked: 1, imported: 1 });
  });
});

describe('remote path mappings (#336)', () => {
  it('imports a torrent whose client-side path differs from the server-side mount', async () => {
    // The client container reports '/dl/…'; the server sees the same files
    // under '/data/dl' through its own mount of the same directory.
    const harness = tvHarness({
      remotePathMappings: [{ clientPath: '/dl', serverPath: '/data/dl' }],
      files: { t1: [{ name: 'Show.S01E02.1080p.mkv', size: 2048, complete: true }] },
    });
    harness.fs.addFile('/data/dl/Show.S01E02.1080p.mkv', 2048);

    const summary = await harness.run();

    expect(summary).toMatchObject({ imported: 1, failed: 0, filesImported: 1 });
    expect(harness.fs.get('/library/Show/Season 01/Show - S01E02.mkv')).toBeDefined();
  });

  it('uses the client path unchanged when the client has no mappings', async () => {
    // The file exists only under the would-be server path — with no mapping
    // configured the sweep still looks at '/dl/…' and fails loudly, exactly
    // as it did before mappings existed.
    const harness = tvHarness({
      files: { t1: [{ name: 'Show.S01E02.1080p.mkv', size: 2048, complete: true }] },
    });
    harness.fs.addFile('/data/dl/Show.S01E02.1080p.mkv', 2048);

    const summary = await harness.run();

    expect(summary).toMatchObject({ imported: 0, failed: 1 });
    expect(harness.rows[0]?.reason).toBe('io_error');
  });

  it('maps onto the server root', async () => {
    const harness = tvHarness({
      remotePathMappings: [{ clientPath: '/dl', serverPath: '/' }],
      files: { t1: [{ name: 'Show.S01E02.1080p.mkv', size: 2048, complete: true }] },
    });
    harness.fs.addFile('/Show.S01E02.1080p.mkv', 2048);

    expect(await harness.run()).toMatchObject({ imported: 1, failed: 0 });
  });

  it.each([
    { moduleId: 'books' as const, name: 'Dune.epub' },
    { moduleId: 'music' as const, name: '01 - Song.flac' },
  ])('never takes the $moduleId attribution from the server-side mount', async ({ moduleId, name }) => {
    // A loose file: '/dl' alone names nobody, and mapping it to a deeper
    // directory must not turn 'data' and 'torrents' into names.
    const harness = createHarness({
      clients: [
        {
          id: 'c1',
          torrents: [torrent({ id: 't1', category: moduleId, downloadPath: '/dl' })],
          files: { t1: [{ name, size: 2048, complete: true }] },
          remotePathMappings: [{ clientPath: '/dl', serverPath: '/data/torrents' }],
        },
      ],
      rootFolders: [rootFolder(moduleId, '/library')],
    });
    harness.fs.addFile(`/data/torrents/${name}`, 2048);

    expect(await harness.run()).toMatchObject({ imported: 0, failed: 1, filesImported: 0 });
    expect(harness.rows[0]?.reason).toBe('unparseable');
  });

  it('still reads the directories a torrent brings along', async () => {
    const harness = createHarness({
      clients: [
        {
          id: 'c1',
          torrents: [torrent({ id: 't1', category: 'books', downloadPath: '/dl' })],
          files: {
            t1: [{ name: 'Frank Herbert/Dune (1965)/dune.epub', size: 2048, complete: true }],
          },
          remotePathMappings: [{ clientPath: '/dl', serverPath: '/data/torrents' }],
        },
      ],
      rootFolders: [rootFolder('books', '/library')],
    });
    harness.fs.addFile('/data/torrents/Frank Herbert/Dune (1965)/dune.epub', 2048);

    expect(await harness.run()).toMatchObject({ imported: 1, failed: 0, filesImported: 1 });
    expect(harness.fs.get('/library/Frank Herbert/Frank Herbert - Dune.epub')).toBeDefined();
  });

  it('applies the mappings on a manual retry too', async () => {
    const harness = tvHarness({
      remotePathMappings: [{ clientPath: '/dl', serverPath: '/data/dl' }],
      files: { t1: [{ name: 'Show.S01E02.1080p.mkv', size: 2048, complete: true }] },
    });
    harness.fs.addFile('/data/dl/Show.S01E02.1080p.mkv', 2048);
    const row = trackedRow();
    harness.rows.push(row);

    const result = await retryDownloadImport(harness.deps, row, harness.logger);

    expect(result).toMatchObject({
      kind: 'retried',
      row: { status: 'imported', filesImported: 1 },
    });
    expect(harness.fs.get('/library/Show/Season 01/Show - S01E02.mkv')).toBeDefined();
  });
});
