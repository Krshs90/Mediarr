import type { Logger } from '../lib/logger.js';
import {
  runDownloadImport,
  type DownloadImportDeps,
  type DownloadImportSweepSummary,
} from '../download-import/pipeline.js';

/** How often the background sweep checks download clients for completed torrents. */
export const DOWNLOAD_IMPORT_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Runs one download.import job (#32). Per-client isolation lives inside
 * the pipeline: an unreachable client writes no rows, so its torrents stay
 * untracked and retry on the next sweep. Manual trigger:
 * POST /api/v1/download-imports/sweep.
 */
export async function runDownloadImportSweep(
  deps: DownloadImportDeps,
  logger: Pick<Logger, 'warn' | 'error'>,
): Promise<DownloadImportSweepSummary> {
  return runDownloadImport(deps, logger);
}