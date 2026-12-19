import type { DownloadImportMode, DownloadImportSettings, RootFolderModule, TorrentDto } from '@mediarr/shared';
import { parseBookFormat } from '@mediarr/module-books';
import { parseMusicQuality } from '@mediarr/module-music';
import type { DownloadClientService } from '../download-clients/service.js';
import type { DownloadGrabRow, DownloadGrabStore } from '../grabs/store.js';
import type { RootFolderRow, RootFolderStore } from '../root-folders/store.js';
import type { Logger } from '../lib/logger.js';
import { classifyCategory } from './categories.js';
import { effectiveFormat, extensionOf, joinPath, planTarget } from './layout.js';
import { errnoCode, type FsOps } from './fsops.js';
import type { DownloadImportSettingsStore } from './settings.js';
import type { DownloadImportStore } from './store.js';

/**
 * The download→library import pipeline (#32): detects completed torrents
 * across the configured download clients, attributes their media files
 * with the modules' filename parsers, and places them into the module's
 * root folder under the entity-folder layout — hardlinking by default so
 * seeding continues (the mode is a setting), with a cross-device fallback
 * to move. Every processed torrent gets a tracking row; failures carry
 * static reasons and are reported, never silently dropped. On ≥1 placed
 * file the sweep enqueues a module.sync job so the library catches up as
 * soon as the media server has scanned.
 *
 * Grab attribution (#29): a torrent the grab pipeline pushed carries its
 * grab record — the record's root-folder override steers placement when
 * it still applies, and the sweep stamps the record with its verdict so
 * the wanted-episode sweep's dedupe reflects reality.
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
 * Link failures that mean "this filesystem can't hardlink" — move is the
 * fallback, so files always arrive and the mode describes the intent, not
 * a hard guarantee. EEXIST is deliberately absent: that's a race the
 * conflict check already covers, and it surfaces as io_error.
 */
const LINK_FALLBACK_CODES = new Set(['EXDEV', 'EPERM', 'EOPNOTSUPP', 'ENOTSUP', 'ENOSYS']);

export interface DownloadImportDeps {
  /** The download-client service: lists configured clients and their torrents. */
  clientService: Pick<DownloadClientService, 'list' | 'listTorrents'>;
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
   * Grab records (#29): the sweep reads the root-folder override a grab
   * recorded for the torrent and stamps the grab with its verdict.
   */
  grabStore: Pick<
    DownloadGrabStore,
    'listSentUnattributed' | 'stampTorrentIdByName' | 'findByTorrent' | 'stampStatusByTorrent'
  >;
}

export type DownloadImportLogger = Pick<Logger, 'warn' | 'error'>;

export interface DownloadImportSweepSummary {
  clients: number;
  /** Completed, untracked torrents attempted. */
  checked: number;
  imported: number;
  failed: number;
  filesImported: number;
  filesSkipped: number;
  syncEnqueued: boolean;
}

interface TorrentImportContext {
  fsOps: FsOps;
  settings: DownloadImportSettings;
  /** Resolved once per sweep — a settings change applies to the next sweep. */
  namingFormats: Record<RootFolderModule, string>;
  rootFolders: RootFolderRow[];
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
  path: string;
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

async function walkMediaFiles(
  fsOps: FsOps,
  savePath: string,
  moduleId: RootFolderModule,
): Promise<MediaFile[]> {
  const found: MediaFile[] = [];
  async function walk(directory: string): Promise<void> {
    const names = await fsOps.readdir(directory);
    for (const name of names) {
      const full = joinPath(directory, name);
      const stats = await fsOps.stat(full);
      // Vanished between readdir and stat: nothing to place.
      if (stats === null) {
        continue;
      }
      if (stats.isDirectory) {
        await walk(full);
      } else if (isMediaFile(moduleId, full)) {
        found.push({ path: full, size: stats.size });
      }
    }
  }
  await walk(savePath);
  // Deterministic processing order: sorted by path.
  found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return found;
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

async function placeFile(
  fsOps: FsOps,
  source: string,
  target: string,
  mode: DownloadImportMode,
): Promise<void> {
  if (mode === 'move') {
    await fsOps.rename(source, target);
    return;
  }
  try {
    await fsOps.link(source, target);
  } catch (error) {
    const code = errnoCode(error);
    if (code !== null && LINK_FALLBACK_CODES.has(code)) {
      await fsOps.rename(source, target);
      return;
    }
    throw error;
  }
}

async function importTorrent(
  clientId: string,
  torrent: TorrentDto,
  context: TorrentImportContext,
  grab: DownloadGrabRow | null,
): Promise<TorrentOutcome> {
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
  const files = await walkMediaFiles(context.fsOps, torrent.downloadPath, moduleId);
  if (files.length === 0) {
    return { status: 'failed', reason: 'no_files', moduleId, filesImported: 0, filesSkipped: 0 };
  }

  // eslint-disable-next-line security/detect-object-injection -- moduleId comes from the RootFolderModule enum; namingFormats is a fixed per-module record
  const format = context.namingFormats[moduleId];
  let filesImported = 0;
  let filesSkipped = 0;
  let duplicateSkips = 0;

  try {
    for (const file of files) {
      const target = planTarget(moduleId, file.path, rootFolder.path, format);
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
    // Placement IO failed (a save path that vanished mid-walk, a disk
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
    if (duplicateSkips === filesSkipped && filesSkipped > 0) {
      // Every file was already in place: an idempotent success.
      return { status: 'imported', reason: null, moduleId, filesImported: 0, filesSkipped };
    }
    return { status: 'failed', reason: 'unparseable', moduleId, filesImported: 0, filesSkipped };
  }
  return { status: 'imported', reason: null, moduleId, filesImported, filesSkipped };
}

export async function runDownloadImport(
  deps: DownloadImportDeps,
  logger: DownloadImportLogger,
): Promise<DownloadImportSweepSummary> {
  // Settings and layouts resolve ONCE per sweep: a settings change applies
  // to the next sweep (the filename-attribution posture, #98).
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
  const context: TorrentImportContext = {
    fsOps: deps.fsOps,
    settings,
    namingFormats,
    rootFolders,
    logger,
  };

  const clients = await deps.clientService.list();
  const summary: DownloadImportSweepSummary = {
    clients: clients.length,
    checked: 0,
    imported: 0,
    failed: 0,
    filesImported: 0,
    filesSkipped: 0,
    syncEnqueued: false,
  };

  for (const client of clients) {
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
    // Sent grabs without a torrent id (#29): the name-match candidates
    // for this client's torrents — a .torrent add through qBittorrent
    // returns no id, so the record is backfilled by title before
    // attribution can read it. A failure degrades attribution, never the
    // sweep.
    let unattributed: Array<{ id: string; title: string }> = [];
    try {
      unattributed = await deps.grabStore.listSentUnattributed(client.id);
    } catch {
      logger.warn({ clientId: client.id }, 'Grab attribution list failed');
    }
    const tracked = await deps.importStore.existingTorrentIds(client.id);
    for (const torrent of torrents) {
      if (tracked.has(torrent.id) || !isCompleted(torrent)) {
        continue;
      }
      summary.checked += 1;
      // Attribution (#29): best-effort enrichment — when the lookup
      // fails, the torrent imports with the fallback root folder and the
      // record goes unstamped; the library outcome is what matters.
      let grab: DownloadGrabRow | null = null;
      try {
        for (const row of unattributed) {
          if (row.title === torrent.name) {
            await deps.grabStore.stampTorrentIdByName(client.id, row.title, torrent.id);
          }
        }
        grab = await deps.grabStore.findByTorrent(client.id, torrent.id);
      } catch (error) {
        logger.warn(
          { clientId: client.id, torrentId: torrent.id, code: rpcErrorCode(error) },
          'Grab attribution lookup failed',
        );
      }
      let outcome: TorrentOutcome;
      try {
        outcome = await importTorrent(client.id, torrent, context, grab);
      } catch (error) {
        // A safety net: importTorrent reports its own IO failures, so
        // reaching here means an unexpected fault. Record it (never
        // silently dropped) and log for diagnosis. An insert failure here
        // (database down) propagates: infrastructure failures are loud.
        logger.error(
          { clientId: client.id, torrentId: torrent.id, code: errnoCode(error) ?? 'internal_error' },
          'Download import failed',
        );
        await deps.importStore.insert({
          clientId: client.id,
          torrentId: torrent.id,
          name: torrent.name,
          moduleId: null,
          status: 'failed',
          reason: 'io_error',
          filesImported: 0,
          filesSkipped: 0,
        });
        summary.failed += 1;
        continue;
      }
      // An insert failure (database down) propagates: infrastructure
      // failures are loud, and the retry re-runs the sweep idempotently.
      await deps.importStore.insert({
        clientId: client.id,
        torrentId: torrent.id,
        name: torrent.name,
        moduleId: outcome.moduleId,
        status: outcome.status,
        reason: outcome.reason,
        filesImported: outcome.filesImported,
        filesSkipped: outcome.filesSkipped,
      });
      if (outcome.status === 'imported') {
        summary.imported += 1;
      } else {
        summary.failed += 1;
      }
      summary.filesImported += outcome.filesImported;
      summary.filesSkipped += outcome.filesSkipped;
      // The sweep's verdict stamps the grab record (#29): idempotent
      // (already-stamped rows are left alone) and a no-op when the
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

/**
 * Static reason code for a listing failure: the download-client service
 * maps RPC failures to errors carrying static codes; anything else is an
 * internal fault.
 */
function rpcErrorCode(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' ? code : 'internal_error';
}