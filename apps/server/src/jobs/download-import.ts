import type { Logger } from '../lib/logger.js';
import {
  runDownloadImport,
  type DownloadImportDeps,
  type DownloadImportSweepSummary,
} from '../download-import/pipeline.js';

/** How often the background sweep checks download clients for completed torrents. */
export const DOWNLOAD_IMPORT_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Builds the download.import job (#32). Per-client isolation lives inside
 * the pipeline: an unreachable client writes no rows, so its torrents stay
 * untracked and retry on the next sweep. Manual trigger:
 * POST /api/v1/download-imports/sweep.
 *
 * One sweep at a time: copying across filesystems can outlast the
 * interval, and a second sweep would start copying the same files. It
 * resolves null instead of waiting, which would tie up a worker slot.
 */
export function createDownloadImportSweep(
  deps: DownloadImportDeps,
  logger: Pick<Logger, 'warn' | 'error'>,
): () => Promise<DownloadImportSweepSummary | null> {
  let running = false;
  return async () => {
    if (running) {
      return null;
    }
    running = true;
    try {
      return await runDownloadImport(deps, logger);
    } finally {
      running = false;
    }
  };
}
