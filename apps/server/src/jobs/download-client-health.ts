import type { Logger } from '../lib/logger.js';
import { DownloadClientError, type DownloadClientService } from '../download-clients/service.js';

/** How often the background sweep re-checks every download client (#33). */
export const DOWNLOAD_CLIENT_HEALTH_INTERVAL_MS = 5 * 60 * 1000;

export interface DownloadClientHealthSweepResult {
  checked: number;
  unhealthy: number;
  /** Clients whose check threw (missing credential, tampered data, ...). */
  errors: number;
}

/**
 * Probes every download client; service.test() persists each outcome so the
 * sweep and the UI share one source of truth (#33 — the sweep #30 deferred).
 * One bad client never aborts the sweep. Logs carry only ids and static
 * codes — probe errors are mapped inside the service and never echo URLs or
 * credentials. Download clients have no enabled flag, so none are skipped.
 */
export async function runDownloadClientHealthCheck(
  service: Pick<DownloadClientService, 'list' | 'test'>,
  logger: Pick<Logger, 'warn'>,
): Promise<DownloadClientHealthSweepResult> {
  const clients = await service.list();
  const result: DownloadClientHealthSweepResult = { checked: 0, unhealthy: 0, errors: 0 };
  for (const client of clients) {
    try {
      const outcome = await service.test(client.id);
      result.checked += 1;
      if (!outcome.ok) {
        result.unhealthy += 1;
      }
    } catch (error) {
      result.errors += 1;
      logger.warn(
        {
          clientId: client.id,
          code: error instanceof DownloadClientError ? error.code : 'internal_error',
        },
        'Download client health check failed',
      );
    }
  }
  return result;
}