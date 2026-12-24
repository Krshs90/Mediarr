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
  // #281 expiry verdicts: the download died or never finished — the
  // release itself is gone, so another one is worth searching.
  torrent_gone: 'release',
  stale: 'release',
  // The client refused the release at grab time (#284). Not an expiry
  // verdict: a client that was just starting up refuses too, so the
  // release gets another chance after the failed-grab cooldown.
  add_rejected: 'release',
};

/**
 * The expiry verdicts (#281). A release that died once is dead for
 * auto-search: re-adding it would only wait out the stale window again,
 * or bring back a torrent somebody removed on purpose.
 */
export const EXPIRY_REASONS: readonly string[] = [
  'torrent_gone',
  'stale',
] satisfies DownloadImportReason[];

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

/**
 * How long a grab may stay `sent` before the sweep treats it as dead
 * (#281): past this window a download that has not completed is not
 * coming back — and while it stays `sent` it blocks the item's
 * auto-search forever.
 */
export const STALE_GRAB_MS = 30 * 24 * 60 * 60 * 1000;

/** A `sent` grab as far as the expiry rule needs it (#281). */
export interface SentGrab {
  id: string;
  /** The release title: what identifies a grab the client gave no id for. */
  title: string;
  torrentId: string | null;
  /** When the grab was pushed to the client. */
  createdAt: Date;
}

/**
 * Which `sent` grabs a sweep should expire (#281): a grab whose torrent
 * is no longer on the client can never be imported (removed, or never
 * added), and one older than the stale window never completed. Gone wins
 * over stale — the removal is the sharper verdict. A grab without a
 * torrent id cannot be checked against the client's list; the window is
 * its only expiry.
 */
export function selectExpiredSentGrabs(
  sent: readonly SentGrab[],
  presentTorrentIds: ReadonlySet<string>,
  now: Date,
): { goneIds: string[]; staleIds: string[] } {
  const goneIds: string[] = [];
  const staleIds: string[] = [];
  for (const grab of sent) {
    if (grab.torrentId !== null && !presentTorrentIds.has(grab.torrentId)) {
      goneIds.push(grab.id);
    } else if (now.getTime() - grab.createdAt.getTime() >= STALE_GRAB_MS) {
      staleIds.push(grab.id);
    }
  }
  return { goneIds, staleIds };
}
