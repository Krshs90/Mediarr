import type { RootFolderModule } from '@mediarr/shared';
import type { HttpFetch } from '../media-servers/clients.js';
import type { MediaServerRow, MediaServerStore } from '../media-servers/store.js';
import type { Logger } from '../lib/logger.js';
import { refreshJellyfinLibrary } from './jellyfin.js';
import { refreshPlexLibrary } from './plex.js';
import { resolveToken } from './sync.js';
import type { LibraryRow, LibraryStore } from './store.js';
import { LibraryFetchError } from './types.js';

/**
 * Post-import catch-up wiring (#294).
 *
 * The import pipeline places files into a module's root folder, and the
 * module.sync job that follows walks the MEDIA SERVER's library — but the
 * server has usually not scanned the new files yet (its own schedule runs
 * on hours or days, and Jellyfin's LibraryMonitor may never notice), so
 * the immediate sync finds nothing new and the item keeps looking missing
 * to the wanted sweeps. This module closes that window from both sides:
 *
 * 1. after files are placed, ask every media server owning a library of
 *    the affected modules to rescan it (Plex: section refresh; Jellyfin:
 *    recursive item refresh — both verified against a live server, see the
 *    refresh functions in plex.ts/jellyfin.ts);
 * 2. queue a delayed module.sync, so the catch-up walk — and the module
 *    imports it chains (#289) — runs after the servers have scanned.
 *
 * Both legs are best-effort: a server that refuses the scan or a queue
 * that rejects the job degrades to the daily sweep and never fails the
 * import. The wanted sweeps' recent-imported-grab shield (grabs/store.ts)
 * is the third leg: even when the catch-up fails outright, an item is not
 * grabbed a second time until the shield expires.
 */

/**
 * How long after placements the catch-up re-sync runs. Long enough for a
 * media server to scan a freshly-placed file (the live Jellyfin 12.4 test
 * found one within 10 s of the section refresh); a missed retry costs the
 * library view its freshness only — the daily sweep and the wanted shield
 * remain the backstops.
 */
export const POST_IMPORT_SYNC_RETRY_DELAY_MS = 5 * 60 * 1000;

export interface PostImportSyncDeps {
  libraryStore: Pick<LibraryStore, 'listLibraries'>;
  mediaServerStore: Pick<MediaServerStore, 'getById'>;
  /** From CREDENTIAL_KEY; absent means credential operations are refused. */
  credentialKey?: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: HttpFetch;
}

function errorCode(error: unknown): string {
  return error instanceof LibraryFetchError ? error.code : 'internal_error';
}

/**
 * Asks every media server that owns a library of the given modules to
 * rescan it, and returns how many scan requests were sent. Per-server
 * isolation: a server missing from the store, or whose credential cannot
 * be resolved, skips only its own libraries — the rest still get their
 * scan. Per-library failures (unreachable, unauthorized) are logged with
 * static codes and never abort the pass.
 */
export async function refreshLibrariesForModules(
  deps: PostImportSyncDeps,
  moduleIds: readonly RootFolderModule[],
  logger: Pick<Logger, 'warn'>,
): Promise<number> {
  const wantedModules = new Set<string>(moduleIds);
  const libraries = await deps.libraryStore.listLibraries();
  const targets = libraries.filter(
    (row) => row.moduleId !== null && wantedModules.has(row.moduleId),
  );
  if (targets.length === 0) {
    return 0;
  }
  const byServer = new Map<string, LibraryRow[]>();
  for (const row of targets) {
    const rows = byServer.get(row.mediaServerId);
    if (rows === undefined) {
      byServer.set(row.mediaServerId, [row]);
    } else {
      rows.push(row);
    }
  }
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  let refreshed = 0;
  for (const [serverId, rows] of byServer) {
    let server: MediaServerRow;
    let token: string;
    try {
      const found = await deps.mediaServerStore.getById(serverId);
      if (found === null) {
        logger.warn({ serverId }, 'Library scan skipped: media server not found');
        continue;
      }
      server = found;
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
        refreshed += 1;
      } catch (error) {
        logger.warn({ libraryId: library.id, code: errorCode(error) }, 'Library scan request failed');
      }
    }
  }
  return refreshed;
}

/**
 * Builds the import pipeline's post-import dep: request the media-server
 * scans, then queue the delayed catch-up re-sync. Never throws — both legs
 * log and degrade; the import verdicts are durably recorded before this
 * runs, and the daily sweep remains the backstop.
 */
export function createPostImportSync(
  deps: PostImportSyncDeps,
  enqueueDelayedSync: () => Promise<unknown>,
  logger: Pick<Logger, 'warn'>,
): (moduleIds: readonly RootFolderModule[]) => Promise<void> {
  return async (moduleIds) => {
    try {
      await refreshLibrariesForModules(deps, moduleIds, logger);
    } catch (error) {
      logger.warn({ code: errorCode(error) }, 'Post-import library scan requests failed');
    }
    try {
      await enqueueDelayedSync();
    } catch {
      logger.warn({ code: 'enqueue_failed' }, 'Post-import sync re-schedule failed');
    }
  };
}