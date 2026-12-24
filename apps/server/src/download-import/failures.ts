import type { DownloadImportReason, RootFolderModule } from '@mediarr/shared';

/**
 * What a failed import means for the item it was grabbed for. A `release`
 * fault says the download itself is no use, so auto-search should look for
 * another one. A `local` fault says the data arrived but this installation
 * couldn't place it — any other release would fail the same way, and
 * fetching one only fills the disk. The Record makes a new reason a
 * compile error until it is classified.
 */
const REASON_FAULT: Readonly<Record<DownloadImportReason, 'release' | 'local'>> = {
  no_category: 'local',
  unknown_category: 'local',
  no_save_path: 'local',
  no_files: 'release',
  no_root_folder: 'local',
  unparseable: 'release',
  target_conflict: 'local',
  io_error: 'local',
};

/** Failure reasons that must not send auto-search after another release. */
export const LOCAL_FAILURE_REASONS: readonly string[] = Object.entries(REASON_FAULT)
  .filter(([, fault]) => fault === 'local')
  .map(([reason]) => reason);

/**
 * How long an io_error waits for its next attempt. A failed attempt can
 * have copied gigabytes before the disk filled up, so it must not repeat
 * on every five-minute sweep.
 */
export const IO_ERROR_RETRY_MS = 60 * 60 * 1000;

/** A torrent's recorded outcome, as far as the retry rule needs it. */
export interface TrackedImport {
  status: 'imported' | 'failed';
  reason: string | null;
  moduleId: RootFolderModule | null;
  /** When this outcome was recorded. */
  createdAt: Date;
}

/**
 * Whether a tracked torrent should be attempted again: only failures whose
 * cause can go away on its own or through setup. A missing root folder
 * retries as soon as the module has one — until then the attempt could
 * only fail the same way.
 */
export function isRetryDue(
  tracked: TrackedImport,
  modulesWithRootFolder: ReadonlySet<RootFolderModule>,
  now: Date,
): boolean {
  if (tracked.status !== 'failed') {
    return false;
  }
  switch (tracked.reason) {
    case 'no_root_folder':
      return tracked.moduleId !== null && modulesWithRootFolder.has(tracked.moduleId);
    case 'io_error':
      return now.getTime() - tracked.createdAt.getTime() >= IO_ERROR_RETRY_MS;
    default:
      return false;
  }
}
