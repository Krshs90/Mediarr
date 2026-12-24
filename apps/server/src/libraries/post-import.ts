import { ROOT_FOLDER_MODULE } from '@mediarr/shared';
import { z } from 'zod';
import type { HttpFetch } from '../media-servers/clients.js';
import type { MediaServerRow, MediaServerStore } from '../media-servers/store.js';
import type { Logger } from '../lib/logger.js';
import { refreshJellyfinLibrary } from './jellyfin.js';
import { refreshPlexLibrary } from './plex.js';
import { resolveToken } from './sync.js';
import type { LibraryRow, LibraryStore } from './store.js';
import { LibraryFetchError } from './types.js';

/**
 * Post-import catch-up (#294): the library.scan job.
 *
 * The import pipeline places files into a module's root folder, and the
 * module.sync job that follows walks the MEDIA SERVER's library — but the
 * server has usually not scanned the new files yet (its own schedule runs
 * on hours or days, and Jellyfin's LibraryMonitor may never notice), so
 * the immediate sync finds nothing new and the item keeps looking missing
 * to the wanted sweeps. This job closes that window:
 *
 * 1. ask every media server owning a library of the affected modules to
 *    rescan it (Plex: section refresh; Jellyfin: item refresh);
 * 2. queue a delayed module.sync, so the catch-up walk — and the module
 *    imports it chains (#289) — runs after the servers have scanned;
 * 3. when a server did not take the request, fail the job so the queue
 *    retries it for the libraries that are left. No sync asks for a scan,
 *    so without the retry a server that was restarting at the wrong moment
 *    would never be asked again.
 *
 * It is a job, not part of the import: an unreachable server costs a
 * timeout per library, which must hold up neither the import lock nor an
 * admin's retry request. The wanted sweeps' recent-import shield
 * (grabs/store.ts) covers the time until the catch-up lands.
 */

/**
 * How long after the scan requests the catch-up re-sync runs. Long enough
 * for a media server to scan a freshly-placed file (the live Jellyfin 12.4
 * test found one within 10 s of the section refresh).
 */
export const POST_IMPORT_SYNC_RETRY_DELAY_MS = 5 * 60 * 1000;

/**
 * Doubling from one minute, eleven attempts span about 17 hours: a server
 * that is down overnight still gets its scan within the 24-hour shield.
 */
export const LIBRARY_SCAN_JOB_OPTS = {
  attempts: 11,
  backoff: { type: 'exponential', delay: 60 * 1000 },
  removeOnComplete: true,
  removeOnFail: true,
};

/**
 * library.scan job payload: the modules that received files, or — on a
 * retry — the libraries whose server has not taken the request yet.
 */
export const LIBRARY_SCAN_JOB_DATA = z.union([
  z.strictObject({ moduleIds: z.array(ROOT_FOLDER_MODULE).min(1) }),
  z.strictObject({ libraryIds: z.array(z.uuid()).min(1) }),
]);
export type LibraryScanJobData = z.infer<typeof LIBRARY_SCAN_JOB_DATA>;

/** The static `code` is what job-failure logging (#288) records. */
export class LibraryScanError extends Error {
  constructor(readonly code: 'invalid_library_scan_job_payload' | 'library_scan_incomplete') {
    super(code);
    this.name = 'LibraryScanError';
  }
}

export interface LibraryScanDeps {
  libraryStore: Pick<LibraryStore, 'listLibraries'>;
  mediaServerStore: Pick<MediaServerStore, 'getById'>;
  /** From CREDENTIAL_KEY; absent means credential operations are refused. */
  credentialKey?: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: HttpFetch;
}

export interface LibraryScanResult {
  /** Libraries whose server accepted the scan request. */
  requested: number;
  /** Libraries whose server did not take the request: worth another attempt. */
  failedLibraryIds: string[];
}

/** The part of a BullMQ `Job` the handler uses. */
export interface LibraryScanJob {
  data: unknown;
  updateData(data: LibraryScanJobData): Promise<void>;
}

function errorCode(error: unknown): string {
  return error instanceof LibraryFetchError ? error.code : 'internal_error';
}

function isTarget(row: LibraryRow, target: LibraryScanJobData): boolean {
  if ('libraryIds' in target) {
    return target.libraryIds.includes(row.id);
  }
  return target.moduleIds.some((moduleId) => moduleId === row.moduleId);
}

/**
 * Asks every media server that owns a targeted library to rescan it.
 * Per-server isolation: a server missing from the store, or whose
 * credential cannot be resolved, skips only its own libraries — and is not
 * reported as failed, since asking again changes nothing until an admin
 * steps in. Per-library request failures are logged with static codes and
 * never abort the pass.
 */
export async function requestLibraryScans(
  deps: LibraryScanDeps,
  target: LibraryScanJobData,
  logger: Pick<Logger, 'warn'>,
): Promise<LibraryScanResult> {
  const result: LibraryScanResult = { requested: 0, failedLibraryIds: [] };
  const libraries = await deps.libraryStore.listLibraries();
  const byServer = new Map<string, LibraryRow[]>();
  for (const row of libraries) {
    if (!isTarget(row, target)) {
      continue;
    }
    const rows = byServer.get(row.mediaServerId);
    if (rows === undefined) {
      byServer.set(row.mediaServerId, [row]);
    } else {
      rows.push(row);
    }
  }
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  for (const [serverId, rows] of byServer) {
    const server: MediaServerRow | null = await deps.mediaServerStore.getById(serverId);
    if (server === null) {
      logger.warn({ serverId }, 'Library scan skipped: media server not found');
      continue;
    }
    let token: string;
    try {
      token = await resolveToken(server, { credentialKey: deps.credentialKey });
    } catch (error) {
      // The same static codes as the sync engine's credential resolution.
      logger.warn(
        { serverId, code: errorCode(error) },
        'Library scan skipped: credential resolution failed',
      );
      continue;
    }
    for (const library of rows) {
      try {
        if (server.type === 'plex') {
          await refreshPlexLibrary(server.url, library.externalId, token, fetchImpl);
        } else {
          await refreshJellyfinLibrary(server.url, library.externalId, token, fetchImpl);
        }
        result.requested += 1;
      } catch (error) {
        result.failedLibraryIds.push(library.id);
        logger.warn({ libraryId: library.id, code: errorCode(error) }, 'Library scan request failed');
      }
    }
  }
  return result;
}

/**
 * Runs one library.scan job. Everything that goes wrong here throws, and
 * the queue's retry (LIBRARY_SCAN_JOB_OPTS) picks it up; the payload is
 * narrowed first, so a retry leaves the servers that did answer alone.
 */
export async function runLibraryScan(
  job: LibraryScanJob,
  deps: LibraryScanDeps,
  enqueueDelayedSync: () => Promise<unknown>,
  logger: Pick<Logger, 'warn'>,
): Promise<LibraryScanResult> {
  const parsed = LIBRARY_SCAN_JOB_DATA.safeParse(job.data);
  if (!parsed.success) {
    throw new LibraryScanError('invalid_library_scan_job_payload');
  }
  const result = await requestLibraryScans(deps, parsed.data, logger);
  if (result.requested > 0) {
    await enqueueDelayedSync();
  }
  if (result.failedLibraryIds.length > 0) {
    await job.updateData({ libraryIds: result.failedLibraryIds });
    throw new LibraryScanError('library_scan_incomplete');
  }
  return result;
}
