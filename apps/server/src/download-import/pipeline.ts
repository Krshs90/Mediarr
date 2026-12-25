import { createHash } from 'node:crypto';
import type {
  DownloadImportMode,
  DownloadImportSettings,
  RemotePathMapping,
  RootFolderModule,
  TorrentDto,
} from '@mediarr/shared';
import { parseBookFormat } from '@mediarr/module-books';
import {
  discFolderNumber,
  indexLooseTrackNumbers,
  musicFolderKey,
  parseMusicQuality,
} from '@mediarr/module-music';
import type { DownloadClientFile } from '../download-clients/clients.js';
import type { DownloadClientService } from '../download-clients/service.js';
import type { DownloadGrabRow, DownloadGrabStore } from '../grabs/store.js';
import type { RootFolderRow, RootFolderStore } from '../root-folders/store.js';
import type { Logger } from '../lib/logger.js';
import {
  isSingleAlbum,
  isSingleBook,
  type BookGrabScope,
  type MusicGrabScope,
} from './attribution.js';
import { classifyCategory } from './categories.js';
import { effectiveFormat, extensionOf, joinPath, planTarget } from './layout.js';
import { isRetryDue, selectExpiredSentGrabs, type SentGrab, type TrackedImport } from './failures.js';
import { errnoCode, type FsOps } from './fsops.js';
import type { ImportLock } from './lock.js';
import { resolveClientPath } from './path-mapping.js';
import { resolveTorrentId } from './sent-grabs.js';
import type { DownloadImportSettingsStore } from './settings.js';
import type { DownloadImportRow, DownloadImportStore } from './store.js';

/**
 * The download→library import pipeline (#32): detects completed torrents
 * across the configured download clients, attributes their media files
 * with the modules' filename parsers, and places them into the module's
 * root folder under the entity-folder layout — hardlinking by default so
 * seeding continues (the mode is a setting), copying where the library is
 * on another filesystem. Every processed torrent gets a tracking row;
 * failures carry static reasons and are reported, never silently dropped,
 * and the fixable ones are attempted again (see failures.ts). On ≥1 placed
 * file the sweep enqueues a module.sync job so the library catches up as
 * soon as the media server has scanned.
 *
 * Grab attribution (#29): a torrent the grab pipeline pushed carries its
 * grab record — the record's root-folder override steers placement when
 * it still applies, and the sweep stamps the record with its verdict so
 * the wanted-episode sweep's dedupe reflects reality.
 *
 * Grab-scope attribution (#280): a music or book download is placed under
 * the album/book its grab recorded — the tracked names outrank the folder
 * guesses, and books attribute within the torrent's own folder, so the
 * download directory is never an artist or an author.
 */

/**
 * Video extensions for the tv/movies media-file filter. The modules grade
 * quality from tokens, not extensions, so the pipeline owns this list;
 * subtitles stay out, and sample files without episode numbering fall out
 * naturally as unparsed (skipped, counted).
 */
const VIDEO_EXTENSIONS = new Set([
  'mkv',
  'mp4',
  'avi',
  'm4v',
  'mov',
  'wmv',
  'webm',
  'mpg',
  'mpeg',
  'ts',
  'm2ts',
  'vob',
  'flv',
  '3gp',
]);

/**
 * Link failures that mean "no hardlink possible here" — a copy is the
 * fallback, so files always arrive and the download stays in place to
 * seed, at the cost of the disk space the link would have saved. EEXIST
 * is deliberately absent: that's a race the conflict check already covers,
 * and it surfaces as io_error.
 */
const LINK_FALLBACK_CODES = new Set(['EXDEV', 'EPERM', 'EOPNOTSUPP', 'ENOTSUP', 'ENOSYS']);

export interface DownloadImportDeps {
  /** The download-client service: lists configured clients and their torrents. */
  clientService: Pick<DownloadClientService, 'list' | 'listTorrents' | 'listTorrentFiles'>;
  importStore: DownloadImportStore;
  settingsStore: DownloadImportSettingsStore;
  rootFolderStore: Pick<RootFolderStore, 'list'>;
  /** Stored naming formats per module; null → the shared default. */
  namingFormats: {
    tv: () => Promise<string | null>;
    movies: () => Promise<string | null>;
    music: () => Promise<string | null>;
    books: () => Promise<string | null>;
  };
  fsOps: FsOps;
  /** Enqueues a module.sync sweep after successful placements. */
  enqueueModuleSync: () => Promise<string>;
  /**
   * Post-import catch-up (#294): queues the library.scan job, which asks
   * the media servers to rescan the libraries of the modules that received
   * files. Only the hand-off to the queue — the requests themselves can
   * take a timeout per library.
   */
  enqueueLibraryScan: (moduleIds: RootFolderModule[]) => Promise<unknown>;
  /**
   * Grab records (#29): the sweep reads the root-folder override a grab
   * recorded for the torrent and stamps the grab with its verdict. The
   * scope lookups (#280) read the album/book a music or book grab
   * recorded — attribution's authority for those downloads.
   */
  grabStore: Pick<
    DownloadGrabStore,
    | 'listSent'
    | 'setTorrentId'
    | 'findByTorrent'
    | 'stampStatusByTorrent'
    | 'expireSentGrabs'
    | 'grabsWithFiledItem'
    | 'findAlbumScope'
    | 'findBookScope'
  >;
  /** Shared by the sweep and the manual retry: one import attempt at a time. */
  importLock: ImportLock;
}

export type DownloadImportLogger = Pick<Logger, 'warn' | 'error'>;

export interface DownloadImportSweepSummary {
  clients: number;
  /** Completed torrents attempted: untracked ones, plus failures due a retry. */
  checked: number;
  imported: number;
  failed: number;
  filesImported: number;
  filesSkipped: number;
  /** Stale `sent` grabs failed by the expiry rule (#281). */
  grabsExpired: number;
  syncEnqueued: boolean;
  /** The #294 catch-up (media-server scans + delayed re-sync) was queued. */
  refreshScheduled: boolean;
}

interface TorrentImportContext {
  clientService: Pick<DownloadClientService, 'listTorrentFiles'>;
  fsOps: FsOps;
  settings: DownloadImportSettings;
  /** Resolved once per sweep — a settings change applies to the next sweep. */
  namingFormats: Record<RootFolderModule, string>;
  rootFolders: RootFolderRow[];
  /** The grab-scope lookups (#280): the album/book names a grab recorded. */
  grabStore: Pick<DownloadGrabStore, 'findAlbumScope' | 'findBookScope'>;
  logger: DownloadImportLogger;
}

interface TorrentOutcome {
  status: 'imported' | 'failed';
  reason: string | null;
  moduleId: RootFolderModule | null;
  filesImported: number;
  filesSkipped: number;
}

interface MediaFile {
  /** Where this server finds the file: the client's path, mapped (#336). */
  path: string;
  /**
   * The path as the client reports it — what attribution reads. The music
   * and book parsers take names from the directories, and the folders of
   * this server's own mount are never an artist or an author.
   */
  clientPath: string;
  /**
   * The client-reported name relative to the torrent's save path — what
   * the books attribution reads (#280), so the download directory itself
   * is never mistaken for an author. Also tells a single album or book
   * from a collection, and a release folder from an artist's.
   */
  torrentPath: string;
  size: number;
}

function isCompleted(torrent: TorrentDto): boolean {
  // Seeding implies completion; so does a full progress bar or a reported
  // completion time — any of the three qualifies, never guessed from less.
  return torrent.progress >= 1 || torrent.completedAt !== null || torrent.status === 'seeding';
}

function isMediaFile(moduleId: RootFolderModule, filePath: string): boolean {
  switch (moduleId) {
    case 'music':
      // The music module's extension→format map IS the audio vocabulary.
      return parseMusicQuality(filePath) !== null;
    case 'books':
      // Same for the books module's ebook vocabulary.
      return parseBookFormat(filePath) !== null;
    case 'tv':
    case 'movies': {
      const extension = extensionOf(filePath);
      return extension !== '' && VIDEO_EXTENSIONS.has(extension);
    }
  }
}

/**
 * Resolves a client-reported file name under the torrent's save path. null
 * for a name that would climb out of it — clients sanitize these, but the
 * name originates in a torrent somebody else made. Windows spellings count
 * too (#388); only the check normalizes, since a backslash is an ordinary
 * filename character on Linux.
 */
function torrentFilePath(savePath: string, name: string): string | null {
  const normalized = name.replaceAll('\\', '/');
  const isAbsolute = normalized.startsWith('/') || /^[a-z]:\//i.test(normalized);
  return isAbsolute || normalized.split('/').includes('..') ? null : joinPath(savePath, name);
}

/**
 * The torrent's own finished media files. The client names them, because
 * the save path is normally shared: walking it would pick up every other
 * torrent in the folder, unfinished ones included.
 */
function selectMediaFiles(
  files: DownloadClientFile[],
  clientSavePath: string,
  remotePathMappings: readonly RemotePathMapping[],
  moduleId: RootFolderModule,
): MediaFile[] {
  // #336: the client names paths as its container sees them; everything
  // that touches the filesystem goes through this client's mappings.
  const savePath = resolveClientPath(clientSavePath, remotePathMappings);
  const found: MediaFile[] = [];
  for (const file of files) {
    const clientPath = torrentFilePath(clientSavePath, file.name);
    if (clientPath !== null && file.complete && isMediaFile(moduleId, clientPath)) {
      found.push({
        path: joinPath(savePath, file.name),
        clientPath,
        torrentPath: file.name,
        size: file.size,
      });
    }
  }
  // Deterministic processing order: sorted by path.
  found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return found;
}

/**
 * Whether the file sits directly in the torrent's top folder, or in a disc
 * folder of it ("Pink Floyd - The Wall/CD1/"). Only there is the folder
 * above the album the download directory; deeper down it is one of the
 * torrent's own ("Pink Floyd/The Wall - Live/").
 */
function isInTopFolder(file: MediaFile): boolean {
  const folders = file.torrentPath.split('/').slice(0, -1);
  if (folders.length > 1 && discFolderNumber(folders[folders.length - 1] ?? '') !== null) {
    folders.pop();
  }
  return folders.length === 1;
}

/**
 * The fallback root-folder rule (#32): the earliest-created row, id as
 * tie-break — deterministic. A grab's recorded override is checked first
 * by resolveRootFolder.
 */
function pickRootFolder(
  rows: RootFolderRow[],
  moduleId: RootFolderModule,
): RootFolderRow | null {
  let best: RootFolderRow | null = null;
  for (const row of rows) {
    if (row.moduleId !== moduleId) {
      continue;
    }
    if (
      best === null ||
      row.createdAt < best.createdAt ||
      (row.createdAt.getTime() === best.createdAt.getTime() && row.id < best.id)
    ) {
      best = row;
    }
  }
  return best;
}

/**
 * Resolves the placement root folder (#29): a grab's recorded override
 * wins when the folder still exists and matches the torrent's module —
 * the set-null FK covers deletion, the module check covers a row that no
 * longer fits. Otherwise the #32 fallback rule applies.
 */
function resolveRootFolder(
  rows: RootFolderRow[],
  moduleId: RootFolderModule,
  grab: DownloadGrabRow | null,
): RootFolderRow | null {
  if (grab !== null && grab.rootFolderId !== null) {
    const override = rows.find((row) => row.id === grab.rootFolderId);
    if (override !== undefined && override.moduleId === moduleId) {
      return override;
    }
  }
  return pickRootFolder(rows, moduleId);
}

/**
 * Copies a file into the library where neither a link nor a rename can
 * reach it. The bytes land under a temporary name first, so the media
 * server never sees half a file; that name is stable per target and not a
 * media extension, so a crashed copy is replaced by the next attempt.
 */
async function copyFile(fsOps: FsOps, source: string, target: string): Promise<void> {
  const slash = target.lastIndexOf('/');
  const digest = createHash('sha256').update(target.slice(slash + 1)).digest('hex').slice(0, 16);
  const partial = joinPath(target.slice(0, slash), `.mediarr-${digest}.partial`);
  await fsOps.remove(partial);
  try {
    await fsOps.copy(source, partial);
    // A copy can take minutes, and rename replaces silently.
    if ((await fsOps.stat(target)) !== null) {
      throw new Error('Target appeared while copying');
    }
    await fsOps.rename(partial, target);
  } catch (error) {
    try {
      await fsOps.remove(partial);
    } catch {
      // The copy's own failure is the one worth reporting.
    }
    throw error;
  }
}

async function placeFile(
  fsOps: FsOps,
  source: string,
  target: string,
  mode: DownloadImportMode,
): Promise<void> {
  try {
    await (mode === 'move' ? fsOps.rename(source, target) : fsOps.link(source, target));
    return;
  } catch (error) {
    const code = errnoCode(error);
    const canCopy =
      code !== null && (mode === 'move' ? code === 'EXDEV' : LINK_FALLBACK_CODES.has(code));
    if (!canCopy) {
      throw error;
    }
  }
  await copyFile(fsOps, source, target);
  if (mode === 'move') {
    try {
      await fsOps.remove(source);
    } catch {
      // The file has landed; a download-side copy that can't be deleted
      // costs disk space, not the import.
    }
  }
}

/** null: the client couldn't name the torrent's files — no verdict, ask again next sweep. */
async function importTorrent(
  clientId: string,
  torrent: TorrentDto,
  context: TorrentImportContext,
  grab: DownloadGrabRow | null,
  /** The client's remote path mappings (#336); empty = paths assumed 1:1. */
  remotePathMappings: readonly RemotePathMapping[],
): Promise<TorrentOutcome | null> {
  const classification = classifyCategory(torrent.category);
  if (classification.kind === 'unclassified') {
    return {
      status: 'failed',
      reason: classification.reason,
      moduleId: null,
      filesImported: 0,
      filesSkipped: 0,
    };
  }
  const moduleId = classification.moduleId;
  if (torrent.downloadPath === null) {
    return {
      status: 'failed',
      reason: 'no_save_path',
      moduleId,
      filesImported: 0,
      filesSkipped: 0,
    };
  }
  const rootFolder = resolveRootFolder(context.rootFolders, moduleId, grab);
  if (rootFolder === null) {
    return {
      status: 'failed',
      reason: 'no_root_folder',
      moduleId,
      filesImported: 0,
      filesSkipped: 0,
    };
  }
  let torrentFiles: DownloadClientFile[];
  try {
    torrentFiles = await context.clientService.listTorrentFiles(clientId, torrent.id);
  } catch (error) {
    context.logger.warn(
      { clientId, torrentId: torrent.id, code: rpcErrorCode(error) },
      'Torrent file listing failed',
    );
    return null;
  }
  const files = selectMediaFiles(
    torrentFiles,
    torrent.downloadPath,
    remotePathMappings,
    moduleId,
  );
  if (files.length === 0) {
    return { status: 'failed', reason: 'no_files', moduleId, filesImported: 0, filesSkipped: 0 };
  }

  // eslint-disable-next-line security/detect-object-injection -- moduleId comes from the RootFolderModule enum; namingFormats is a fixed per-module record
  const format = context.namingFormats[moduleId];

  // Grab-scope attribution (#280): the album or book the grab recorded is
  // the authority for music and books placement — the download folder's
  // guesses lose to it. Best-effort like the grab lookup itself: a failed
  // scope query degrades to folder attribution, never fails the import.
  // The scope names one album or book, so a collection grabbed for one of
  // its items keeps folder attribution: applying it to every file would
  // file the other items under the wrong name.
  const torrentPaths = files.map((file) => file.torrentPath);
  let musicScope: MusicGrabScope | null = null;
  let bookScope: BookGrabScope | null = null;
  if (
    grab !== null &&
    moduleId === 'music' &&
    grab.albumId !== null &&
    isSingleAlbum(torrentPaths)
  ) {
    try {
      musicScope = await context.grabStore.findAlbumScope(grab.albumId);
    } catch (error) {
      context.logger.warn(
        { clientId, torrentId: torrent.id, code: rpcErrorCode(error) },
        'Grab album scope lookup failed',
      );
    }
  } else if (
    grab !== null &&
    moduleId === 'books' &&
    grab.bookId !== null &&
    isSingleBook(torrentPaths)
  ) {
    try {
      bookScope = await context.grabStore.findBookScope(grab.bookId);
    } catch (error) {
      context.logger.warn(
        { clientId, torrentId: torrent.id, code: rpcErrorCode(error) },
        'Grab book scope lookup failed',
      );
    }
  }

  let filesImported = 0;
  let filesSkipped = 0;
  let duplicateSkips = 0;
  const looseNumbers = indexLooseTrackNumbers(files.map((file) => file.clientPath));

  try {
    for (const file of files) {
      // Books attribute within the torrent's own folder (#280): the client
      // path's leading segments are the download directory, never an
      // author. Music and the video modules keep the client path — their
      // rules read the torrent's own directories, and musicPath tells the
      // music parser when the folder above is the download directory.
      const attributionPath = moduleId === 'books' ? file.torrentPath : file.clientPath;
      const target = planTarget(moduleId, attributionPath, rootFolder.path, format, {
        musicScope,
        bookScope,
        musicPath: {
          releaseFolder: isInTopFolder(file),
          folderNumbers: looseNumbers.get(musicFolderKey(file.clientPath)),
        },
      });
      if (target === null) {
        // The layout can't attribute this file (a sample, a loose file):
        // skipped and counted, never guessed.
        filesSkipped += 1;
        continue;
      }
      const targetPath = joinPath(target.directory, target.fileName);
      const existing = await context.fsOps.stat(targetPath);
      if (existing !== null) {
        if (existing.isDirectory || existing.size !== file.size) {
          // A directory in the file's place, or a same-named file of a
          // different size: a real conflict — abort the torrent, reported.
          // Files placed before the conflict stay; a re-run skips them as
          // duplicates.
          return {
            status: 'failed',
            reason: 'target_conflict',
            moduleId,
            filesImported,
            filesSkipped,
          };
        }
        // Equal size at the target: already imported (idempotent re-run).
        filesSkipped += 1;
        duplicateSkips += 1;
        continue;
      }
      // Checked before mkdir: a download folder this server can't see must
      // not leave a trail of empty library folders behind.
      if ((await context.fsOps.stat(file.path)) === null) {
        throw new Error('Source file is missing');
      }
      await context.fsOps.mkdir(target.directory);
      await placeFile(context.fsOps, file.path, targetPath, context.settings.mode);
      if (context.settings.fileMode !== null) {
        try {
          // Hardlinked files share an inode: the chmod also touches the
          // download-side copy — inherent to hardlinking, same as Sonarr.
          await context.fsOps.chmod(targetPath, Number.parseInt(context.settings.fileMode, 8));
        } catch {
          // Permissions are best-effort: the file has landed, and a chmod
          // failure never fails the import — the placement is the outcome.
        }
      }
      filesImported += 1;
    }
  } catch {
    // Placement IO failed (a save path this server can't see, a disk
    // fault): reported as io_error with whatever landed before the
    // failure — never silently dropped.
    context.logger.error(
      {
        clientId,
        torrentId: torrent.id,
        reason: 'io_error',
      },
      'Download import placement failed',
    );
    return { status: 'failed', reason: 'io_error', moduleId, filesImported, filesSkipped };
  }

  if (filesImported === 0) {
    if (duplicateSkips > 0) {
      // Everything attributable was already in place: an idempotent
      // success. Files the layout can't attribute don't change that, just
      // as they don't fail a first run (#386).
      return { status: 'imported', reason: null, moduleId, filesImported: 0, filesSkipped };
    }
    return { status: 'failed', reason: 'unparseable', moduleId, filesImported: 0, filesSkipped };
  }
  return { status: 'imported', reason: null, moduleId, filesImported, filesSkipped };
}

/**
 * The per-sweep import context: settings, naming formats and root folders
 * resolve ONCE (a settings change applies to the next sweep — the
 * filename-attribution posture, #98). A manual retry (#281) builds the
 * same context, so a retried torrent places exactly like a swept one.
 */
async function buildContext(
  deps: DownloadImportDeps,
  logger: DownloadImportLogger,
): Promise<TorrentImportContext> {
  const settings = await deps.settingsStore.getSettings();
  const [storedTv, storedMovies, storedMusic, storedBooks] = await Promise.all([
    deps.namingFormats.tv(),
    deps.namingFormats.movies(),
    deps.namingFormats.music(),
    deps.namingFormats.books(),
  ]);
  const namingFormats: Record<RootFolderModule, string> = {
    tv: effectiveFormat('tv', storedTv),
    movies: effectiveFormat('movies', storedMovies),
    music: effectiveFormat('music', storedMusic),
    books: effectiveFormat('books', storedBooks),
  };
  const rootFolders = await deps.rootFolderStore.list();
  return {
    clientService: deps.clientService,
    fsOps: deps.fsOps,
    settings,
    namingFormats,
    rootFolders,
    grabStore: deps.grabStore,
    logger,
  };
}

/**
 * Links a client's `sent` grabs to its torrents and settles the ones whose
 * torrent already has a verdict; returns those still waiting for one.
 *
 * Linking (#29): a .torrent add through qBittorrent returns no id, and a
 * hybrid magnet's id is not the one the client lists, so the record is
 * updated before attribution can read it.
 *
 * Settling (#281): the sweep passes over a torrent it has already dealt
 * with, so a repeated grab of one would never be stamped. It takes the
 * recorded verdict, not an expiry one.
 */
async function reconcileSentGrabs(
  deps: Pick<DownloadImportDeps, 'grabStore'>,
  logger: DownloadImportLogger,
  clientId: string,
  sentGrabs: readonly SentGrab[],
  torrents: readonly TorrentDto[],
  tracked: ReadonlyMap<string, TrackedImport>,
  modulesWithRootFolder: ReadonlySet<RootFolderModule>,
): Promise<SentGrab[]> {
  const now = new Date();
  const verdicts = new Map(
    [...tracked].filter(([, verdict]) => !isRetryDue(verdict, modulesWithRootFolder, now)),
  );
  const settledIds = new Set(verdicts.keys());
  const completedFirst = [
    ...torrents.filter((torrent) => isCompleted(torrent)),
    ...torrents.filter((torrent) => !isCompleted(torrent)),
  ];
  const pending: SentGrab[] = [];
  for (const grab of sentGrabs) {
    const torrentId = resolveTorrentId(grab, completedFirst, settledIds, now);
    const verdict = torrentId === null ? undefined : verdicts.get(torrentId);
    try {
      if (torrentId !== null && torrentId !== grab.torrentId) {
        await deps.grabStore.setTorrentId(grab.id, torrentId);
      }
      if (torrentId !== null && verdict !== undefined) {
        await deps.grabStore.stampStatusByTorrent(
          clientId,
          torrentId,
          verdict.status,
          verdict.reason,
        );
        continue;
      }
      pending.push({ ...grab, torrentId });
    } catch (error) {
      // Left out of this sweep's expiry: with its record out of date the
      // grab can't be judged. The next sweep tries again.
      logger.warn(
        { clientId, grabId: grab.id, code: rpcErrorCode(error) },
        'Sent grab reconciliation failed',
      );
    }
  }
  return pending;
}

/**
 * Whether the media servers must scan for this torrent (#294): its files
 * are in the library. That includes an import whose files were all in
 * place already — a torrent only gets here again when the attempt that
 * placed them ended before recording it — and one that failed half way.
 */
function owesScan(outcome: TorrentOutcome): boolean {
  return outcome.moduleId !== null && (outcome.status === 'imported' || outcome.filesImported > 0);
}

/**
 * Hands every scan still owed to the queue (#294), including those of an
 * earlier sweep that stopped before it got here. Cleared only once the job
 * is queued, so a failure leaves them to the next sweep. Never throws: the
 * placements landed, and it also runs while an error is on its way out.
 */
async function handOffPendingScans(
  deps: Pick<DownloadImportDeps, 'importStore' | 'enqueueLibraryScan'>,
  logger: DownloadImportLogger,
): Promise<boolean> {
  try {
    const pending = await deps.importStore.pendingScans();
    const moduleIds = new Set(pending.flatMap((row) => (row.moduleId === null ? [] : [row.moduleId])));
    if (moduleIds.size === 0) {
      return false;
    }
    await deps.enqueueLibraryScan([...moduleIds]);
    await deps.importStore.clearPendingScans(pending.map((row) => row.id));
    return true;
  } catch {
    logger.warn({ code: 'schedule_failed' }, 'Post-import library scan scheduling failed');
    return false;
  }
}

export async function runDownloadImport(
  deps: DownloadImportDeps,
  logger: DownloadImportLogger,
): Promise<DownloadImportSweepSummary> {
  let summary: DownloadImportSweepSummary;
  let refreshScheduled: boolean;
  try {
    summary = await sweepClients(deps, logger);
  } finally {
    // Also when the sweep aborts: the files it placed are in the library.
    refreshScheduled = await handOffPendingScans(deps, logger);
  }
  return { ...summary, refreshScheduled };
}

async function sweepClients(
  deps: DownloadImportDeps,
  logger: DownloadImportLogger,
): Promise<DownloadImportSweepSummary> {
  const context = await buildContext(deps, logger);
  const modulesWithRootFolder = new Set(context.rootFolders.map((row) => row.moduleId));

  const clients = await deps.clientService.list();
  const summary: DownloadImportSweepSummary = {
    clients: clients.length,
    checked: 0,
    imported: 0,
    failed: 0,
    filesImported: 0,
    filesSkipped: 0,
    grabsExpired: 0,
    syncEnqueued: false,
    refreshScheduled: false,
  };

  for (const client of clients) {
    // Read BEFORE the client's torrents (#281): a grab is recorded after
    // its torrent was added, so every grab in this snapshot had its chance
    // to be listed. One made while the sweep copies files is not judged
    // against a listing older than itself. A failure degrades attribution
    // and expiry, never the sweep.
    let sentGrabs: SentGrab[] = [];
    try {
      sentGrabs = await deps.grabStore.listSent(client.id);
    } catch (error) {
      logger.warn(
        { clientId: client.id, code: rpcErrorCode(error) },
        'Sent grab listing failed',
      );
    }
    let torrents: TorrentDto[];
    try {
      torrents = await deps.clientService.listTorrents(client.id);
    } catch (error) {
      // One unreachable client never aborts the sweep — and with no rows
      // written, its torrents stay untracked and retry on the next sweep.
      logger.warn(
        { clientId: client.id, code: rpcErrorCode(error) },
        'Download client listing failed',
      );
      continue;
    }
    const tracked = await deps.importStore.trackedTorrents(client.id);
    const pendingGrabs = await reconcileSentGrabs(
      deps,
      logger,
      client.id,
      sentGrabs,
      torrents,
      tracked,
      modulesWithRootFolder,
    );
    for (const torrent of torrents) {
      if (!isCompleted(torrent)) {
        continue;
      }
      const previous = tracked.get(torrent.id);
      if (previous !== undefined && !isRetryDue(previous, modulesWithRootFolder, new Date())) {
        continue;
      }
      // A manual retry is placing files: this torrent stays as it is and
      // the next sweep takes it up.
      const release = deps.importLock.tryAcquire();
      if (release === null) {
        continue;
      }
      try {
        summary.checked += 1;
        // Attribution (#29): best-effort enrichment — when the lookup
        // fails, the torrent imports with the fallback root folder and the
        // record goes unstamped; the library outcome is what matters.
        let grab: DownloadGrabRow | null = null;
        try {
          grab = await deps.grabStore.findByTorrent(client.id, torrent.id);
        } catch (error) {
          logger.warn(
            { clientId: client.id, torrentId: torrent.id, code: rpcErrorCode(error) },
            'Grab attribution lookup failed',
          );
        }
        let outcome: TorrentOutcome | null;
        try {
          outcome = await importTorrent(
            client.id,
            torrent,
            context,
            grab,
            client.remotePathMappings,
          );
        } catch (error) {
          // A safety net: importTorrent reports its own IO failures, so
          // reaching here means an unexpected fault. Record it (never
          // silently dropped) and log for diagnosis. A write failure here
          // (database down) propagates: infrastructure failures are loud.
          logger.error(
            { clientId: client.id, torrentId: torrent.id, code: errnoCode(error) ?? 'internal_error' },
            'Download import failed',
          );
          await deps.importStore.record({
            clientId: client.id,
            torrentId: torrent.id,
            name: torrent.name,
            moduleId: null,
            status: 'failed',
            reason: 'io_error',
            filesImported: 0,
            filesSkipped: 0,
            scanPending: false,
          });
          summary.failed += 1;
          continue;
        }
        if (outcome === null) {
          continue;
        }
        // A write failure (database down) propagates: infrastructure
        // failures are loud, and the retry re-runs the sweep idempotently.
        await deps.importStore.record({
          clientId: client.id,
          torrentId: torrent.id,
          name: torrent.name,
          moduleId: outcome.moduleId,
          status: outcome.status,
          reason: outcome.reason,
          filesImported: outcome.filesImported,
          filesSkipped: outcome.filesSkipped,
          scanPending: owesScan(outcome),
        });
        if (outcome.status === 'imported') {
          summary.imported += 1;
        } else {
          summary.failed += 1;
        }
        summary.filesImported += outcome.filesImported;
        summary.filesSkipped += outcome.filesSkipped;
        // The sweep's verdict stamps the grab record (#29): idempotent
        // (an imported grab is never reopened) and a no-op when the
        // torrent wasn't grabbed. A failed stamp is logged, never fatal —
        // the import outcome is durably recorded above.
        try {
          await deps.grabStore.stampStatusByTorrent(
            client.id,
            torrent.id,
            outcome.status === 'imported' ? 'imported' : 'failed',
            outcome.reason,
          );
        } catch {
          logger.warn(
            { clientId: client.id, torrentId: torrent.id },
            'Grab status stamp failed',
          );
        }
      } finally {
        release();
      }
    }
    // Stale `sent` grabs (#281): a torrent that left the client (removed,
    // or never added) can never be imported, and one that never completed
    // within the stale window blocks the item's auto-search forever. Both
    // fail the grab with a release-fault reason so the wanted sweeps take
    // it up again. Best-effort: a failed expiry query is logged, never
    // fatal — the import verdicts above are what matter.
    try {
      const expiry = selectExpiredSentGrabs(
        pendingGrabs,
        new Set(torrents.map((entry) => entry.id)),
        new Date(),
      );
      if (expiry.goneIds.length > 0) {
        summary.grabsExpired += await deps.grabStore.expireSentGrabs(
          expiry.goneIds,
          'torrent_gone',
        );
      }
      // A grab that never got a torrent id may well have been imported
      // without anything linking the two. When its item has its files, the
      // grab blocks nothing, and calling it failed would be a guess.
      const unidentified = new Set(
        pendingGrabs.filter((grab) => grab.torrentId === null).map((grab) => grab.id),
      );
      const filed = await deps.grabStore.grabsWithFiledItem(
        expiry.staleIds.filter((id) => unidentified.has(id)),
      );
      const staleIds = expiry.staleIds.filter((id) => !filed.has(id));
      if (staleIds.length > 0) {
        summary.grabsExpired += await deps.grabStore.expireSentGrabs(staleIds, 'stale');
      }
    } catch (error) {
      logger.warn(
        { clientId: client.id, code: rpcErrorCode(error) },
        'Stale grab expiry failed',
      );
    }
  }

  if (summary.filesImported > 0) {
    try {
      await deps.enqueueModuleSync();
      summary.syncEnqueued = true;
    } catch {
      // The placements landed; a failed sync enqueue is logged, not fatal —
      // the daily sweep remains the backstop.
      logger.warn({ code: 'enqueue_failed' }, 'Module sync enqueue after download import failed');
    }
  }
  return summary;
}

/** What a manual retry (#281) concluded: a verdict was recorded, or the retry could not run. */
export type DownloadImportRetryResult =
  | { kind: 'retried'; row: DownloadImportRow | null }
  | { kind: 'torrent_gone' }
  /** The torrent is still downloading: importing now would place part of it. */
  | { kind: 'not_completed' }
  /** The sweep or another retry is placing files right now. */
  | { kind: 'busy' }
  | { kind: 'client_error' };

/**
 * Manual retry (#281): re-runs one failed torrent's import on demand —
 * forced, whatever the automatic retry rule says, because an admin who
 * hits retry has usually just fixed the cause (added the root folder,
 * removed the conflicting file). The verdict is recorded and the grab
 * stamped exactly like the sweep's; any placed file enqueues the module
 * sync.
 */
export async function retryDownloadImport(
  deps: DownloadImportDeps,
  row: DownloadImportRow,
  logger: DownloadImportLogger,
): Promise<DownloadImportRetryResult> {
  const release = deps.importLock.tryAcquire();
  if (release === null) {
    return { kind: 'busy' };
  }
  try {
    return await retryLocked(deps, row, logger);
  } finally {
    release();
    // After the lock: the next import need not wait for the queue.
    await handOffPendingScans(deps, logger);
  }
}

async function retryLocked(
  deps: DownloadImportDeps,
  row: DownloadImportRow,
  logger: DownloadImportLogger,
): Promise<DownloadImportRetryResult> {
  let torrents: TorrentDto[];
  // #336: the retry resolves paths through the client's stored mappings
  // exactly like the sweep — one list() read carries them.
  let remotePathMappings: readonly RemotePathMapping[];
  try {
    const client = (await deps.clientService.list()).find((entry) => entry.id === row.clientId);
    remotePathMappings = client?.remotePathMappings ?? [];
    torrents = await deps.clientService.listTorrents(row.clientId);
  } catch (error) {
    logger.warn(
      { clientId: row.clientId, torrentId: row.torrentId, code: rpcErrorCode(error) },
      'Retry listing failed',
    );
    return { kind: 'client_error' };
  }
  const torrent = torrents.find((entry) => entry.id === row.torrentId);
  if (torrent === undefined) {
    return { kind: 'torrent_gone' };
  }
  if (!isCompleted(torrent)) {
    return { kind: 'not_completed' };
  }
  const context = await buildContext(deps, logger);
  // Attribution override (#29) — best-effort, same as the sweep.
  let grab: DownloadGrabRow | null = null;
  try {
    grab = await deps.grabStore.findByTorrent(row.clientId, row.torrentId);
  } catch (error) {
    logger.warn(
      { clientId: row.clientId, torrentId: row.torrentId, code: rpcErrorCode(error) },
      'Grab attribution lookup failed',
    );
  }
  const outcome = await importTorrent(row.clientId, torrent, context, grab, remotePathMappings);
  if (outcome === null) {
    // The client couldn't name the torrent's files — no verdict, nothing
    // recorded; the caller answers "try again later".
    return { kind: 'client_error' };
  }
  // A write failure (database down) propagates: infrastructure failures
  // are loud — the same posture as the sweep.
  const recorded = await deps.importStore.record({
    clientId: row.clientId,
    torrentId: row.torrentId,
    name: torrent.name,
    moduleId: outcome.moduleId,
    status: outcome.status,
    reason: outcome.reason,
    filesImported: outcome.filesImported,
    filesSkipped: outcome.filesSkipped,
    scanPending: owesScan(outcome),
  });
  try {
    await deps.grabStore.stampStatusByTorrent(
      row.clientId,
      row.torrentId,
      outcome.status === 'imported' ? 'imported' : 'failed',
      outcome.reason,
    );
  } catch {
    logger.warn(
      { clientId: row.clientId, torrentId: row.torrentId },
      'Grab status stamp failed',
    );
  }
  // Like the sweep: files placed before a failure are in the library too.
  if (outcome.filesImported > 0) {
    try {
      await deps.enqueueModuleSync();
    } catch {
      // The placements landed; a failed sync enqueue is logged, not fatal
      // — the daily sweep remains the backstop.
      logger.warn(
        { code: 'enqueue_failed' },
        'Module sync enqueue after manual retry failed',
      );
    }
  }
  // record() answers null only when a racing sweep imported the torrent
  // first — the row is then readable and its verdict is the final one.
  return { kind: 'retried', row: recorded ?? (await deps.importStore.get(row.id)) };
}

/**
 * Static reason code for a listing failure: the download-client service
 * maps RPC failures to errors carrying static codes; anything else is an
 * internal fault.
 */
function rpcErrorCode(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' ? code : 'internal_error';
}