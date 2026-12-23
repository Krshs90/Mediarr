import { z } from 'zod';
import type { Logger } from '../lib/logger.js';
import {
  syncLibrary,
  syncServer,
  type LibrarySyncDeps,
  type SyncLibraryOutcome,
} from '../libraries/sync.js';
import { LibraryFetchError } from '../libraries/types.js';

/** How often the background sweep re-syncs every configured library. */
export const LIBRARY_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * module.sync job payload (issue #63): empty data is the daily full sweep;
 * a targeted job names one server or one library. When both are present the
 * library wins — the API never sends both, this is only a defined tie-break.
 */
export const MODULE_SYNC_JOB_DATA = z.object({
  serverId: z.uuid().optional(),
  libraryId: z.uuid().optional(),
});
export type ModuleSyncJobData = z.infer<typeof MODULE_SYNC_JOB_DATA>;

/** The static `code` is what job-failure logging (#288) records. */
export class ModuleSyncPayloadError extends Error {
  readonly code = 'invalid_module_sync_job_payload';

  constructor() {
    super('invalid_module_sync_job_payload');
    this.name = 'ModuleSyncPayloadError';
  }
}

export interface LibrarySyncRunResult {
  mode: 'sweep' | 'server' | 'library';
  synced: number;
  errors: number;
}

/**
 * Runs one module.sync job. A sweep isolates per-server failures the same way
 * runMediaServerHealthCheck isolates per-server probe failures; per-library
 * isolation lives inside syncServer. Job data comes from our own enqueue
 * paths, so an unparseable payload is a bug and fails the job loudly — with a
 * static message, never the payload itself.
 */
export async function runLibrarySync(
  data: unknown,
  deps: LibrarySyncDeps,
  logger: Pick<Logger, 'warn'>,
): Promise<LibrarySyncRunResult> {
  const parsed = MODULE_SYNC_JOB_DATA.safeParse(data);
  if (!parsed.success) {
    throw new ModuleSyncPayloadError();
  }
  const { serverId, libraryId } = parsed.data;

  if (libraryId) {
    const outcome: SyncLibraryOutcome = await syncLibrary(libraryId, deps, logger);
    return {
      mode: 'library',
      synced: outcome.status === 'synced' ? 1 : 0,
      errors: outcome.status === 'error' ? 1 : 0,
    };
  }
  if (serverId) {
    const result = await syncServer(serverId, deps, logger);
    return { mode: 'server', synced: result.synced, errors: result.errors };
  }

  const servers = await deps.mediaServerStore.list();
  let synced = 0;
  let errors = 0;
  for (const server of servers) {
    try {
      const result = await syncServer(server.id, deps, logger);
      synced += result.synced;
      errors += result.errors;
    } catch (error) {
      // One broken server never aborts the sweep (same pattern as the health job).
      errors += 1;
      logger.warn(
        {
          serverId: server.id,
          code: error instanceof LibraryFetchError ? error.code : 'internal_error',
        },
        'Library sync failed',
      );
    }
  }
  return { mode: 'sweep', synced, errors };
}