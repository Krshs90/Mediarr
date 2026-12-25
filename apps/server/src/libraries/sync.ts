import type { Logger } from '../lib/logger.js';
import { decryptSecret } from '../lib/crypto.js';
import type { HttpFetch } from '../media-servers/clients.js';
import type { MediaServerRow, MediaServerStore } from '../media-servers/store.js';
import { mapContentTypeToModule } from './mapping.js';
import { fetchPlexLibraries, walkPlexItems } from './plex.js';
import { fetchJellyfinLibraries, walkJellyfinItems } from './jellyfin.js';
import { LibraryFetchError, type DiscoveredItem, type DiscoveredLibrary } from './types.js';
import type { LibraryRow, LibraryStore } from './store.js';

/**
 * Incremental library sync (issue #63). Every pass is a full walk of the
 * library; only rows whose server-side state changed (or that are new) get
 * written, and rows whose externalId vanished from the walk get pruned —
 * which is only safe because the walk is full. The one exception: a library
 * that had items and is suddenly listed empty is treated as a failed walk
 * (`empty_listing`, #277), because an unmounted drive looks exactly like that
 * and pruning would mark everything in it missing and re-download it.
 *
 * Change detection has two signals (issue #97):
 * - a server mtime (DateModified on Jellyfin 10.x, updatedAt on Plex) —
 *   strictly-newer wins;
 * - a listing fingerprint (media_items.change_key) for servers that report
 *   no mtime. Jellyfin 12.x drops DateModified from every surface it serves
 *   (/Items listings, item details — and /Library/Media/Updated is dead
 *   there: GET answers 405 and POST+JSON answers 204 for every query shape,
 *   verified against a live 12.4), so the walker fingerprints the fields the
 *   listing still carries instead.
 */
export interface LibrarySyncDeps {
  libraryStore: LibraryStore;
  mediaServerStore: MediaServerStore;
  /** From CREDENTIAL_KEY; absent means credential operations are refused. */
  credentialKey?: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: HttpFetch;
}

export interface SyncLibraryOutcome {
  libraryId: string;
  status: 'synced' | 'skipped' | 'error';
  /** Static reason code when status is 'error'. */
  code?: string;
  /** Item rows written when synced. */
  written?: number;
}

export interface SyncServerResult {
  serverId: string;
  /** Library rows walked or skipped after reconciliation. */
  libraries: number;
  synced: number;
  /** Libraries with no mapped module — rows kept, item walk skipped. */
  skipped: number;
  /** Server-level failure counts as one; per-library failures add up. */
  errors: number;
}

/** A stored incremental cursor (what getItemCursors returns per item). */
export interface StoredCursor {
  updatedAt: Date | null;
  changeKey: string | null;
}

/**
 * True when a discovered item must overwrite the stored row: new items always
 * do; otherwise a server mtime, when the server reports one, wins with
 * strictly-newer. Without an mtime the listing fingerprint decides (issue
 * #97) — a differing or newly-available key rewrites once and then settles.
 * With neither signal, the legacy rule applies: a discovered null mtime
 * against a stored one rewrites once, then null/null never changes.
 */
export function isItemChanged(item: DiscoveredItem, stored: StoredCursor | undefined): boolean {
  if (stored === undefined) {
    return true;
  }
  if (item.updatedAt !== null) {
    return stored.updatedAt === null || item.updatedAt.getTime() > stored.updatedAt.getTime();
  }
  if (item.changeKey !== null) {
    return item.changeKey !== stored.changeKey;
  }
  return stored.updatedAt !== null;
}

function errorCode(error: unknown): string {
  return error instanceof LibraryFetchError ? error.code : 'internal_error';
}

/**
 * Decrypts the server's stored credential. Missing key or credential, and
 * tampered ciphertext, all surface as static codes (credential_key_required,
 * credential_required, internal_error) — never plaintext or upstream values.
 * Shared with the post-import refresh (#294), which needs the token for the
 * scan requests but none of the sync engine's other deps.
 */
export async function resolveToken(
  server: MediaServerRow,
  deps: Pick<LibrarySyncDeps, 'credentialKey'>,
): Promise<string> {
  if (!deps.credentialKey) {
    throw new LibraryFetchError('credential_key_required');
  }
  if (!server.credential) {
    throw new LibraryFetchError('credential_required');
  }
  return decryptSecret(deps.credentialKey, server.credential);
}

async function markLibraryError(
  store: LibraryStore,
  libraryId: string,
  code: string,
): Promise<void> {
  await store.updateLibrary(libraryId, { syncState: 'error', lastError: code });
}

/** Walks one library's items and persists the incremental delta. */
async function syncLibraryRow(
  library: LibraryRow,
  server: MediaServerRow,
  token: string,
  deps: LibrarySyncDeps,
  logger: Pick<Logger, 'warn'>,
): Promise<SyncLibraryOutcome> {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  try {
    // The UI polls this state, so mark the library syncing before the walk:
    // a crash mid-walk leaves it 'syncing' until the next run overwrites it.
    await deps.libraryStore.updateLibrary(library.id, { syncState: 'syncing' });
    const cursors = await deps.libraryStore.getItemCursors(library.id);
    const discovered: DiscoveredItem[] =
      server.type === 'plex'
        ? await walkPlexItems(
            server.url,
            library.externalId,
            library.contentType,
            token,
            fetchImpl,
          )
        : await walkJellyfinItems(server.url, token, library.externalId, fetchImpl);

    // A dedupe-by-id pass: a server repeating an id within one walk must not
    // produce two values rows for the same conflict target.
    const discoveredIds = new Set<string>();
    const changed = new Map<string, DiscoveredItem>();
    for (const item of discovered) {
      discoveredIds.add(item.externalId);
      if (isItemChanged(item, cursors.get(item.externalId))) {
        changed.set(item.externalId, item);
      }
    }
    if (discoveredIds.size === 0 && cursors.size > 0) {
      throw new LibraryFetchError('empty_listing');
    }
    const removed = [...cursors.keys()].filter((externalId) => !discoveredIds.has(externalId));

    if (changed.size > 0) {
      await deps.libraryStore.upsertItems(library.id, [...changed.values()]);
    }
    if (removed.length > 0) {
      await deps.libraryStore.deleteItems(library.id, removed);
    }
    await deps.libraryStore.updateLibrary(library.id, {
      syncState: 'idle',
      lastSyncAt: new Date(),
      lastError: null,
      itemCount: discoveredIds.size,
    });
    return { libraryId: library.id, status: 'synced', written: changed.size };
  } catch (error) {
    const code = errorCode(error);
    await markLibraryError(deps.libraryStore, library.id, code);
    logger.warn({ libraryId: library.id, code }, 'Library sync failed');
    return { libraryId: library.id, status: 'error', code };
  }
}

/**
 * Syncs every library of one media server: discovers sections, reconciles
 * library rows (insert/update new, delete vanished — items cascade), then
 * walks each mapped library. Per-library fetch failures are isolated: one
 * bad library lands in sync_state=error and never blocks the others.
 */
export async function syncServer(
  serverId: string,
  deps: LibrarySyncDeps,
  logger: Pick<Logger, 'warn'>,
): Promise<SyncServerResult> {
  const result: SyncServerResult = { serverId, libraries: 0, synced: 0, skipped: 0, errors: 0 };
  const server = await deps.mediaServerStore.getById(serverId);
  if (!server) {
    logger.warn({ serverId }, 'Library sync skipped: media server not found');
    return result;
  }

  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  let discoveredLibraries: DiscoveredLibrary[];
  let token: string;
  try {
    token = await resolveToken(server, deps);
    discoveredLibraries =
      server.type === 'plex'
        ? await fetchPlexLibraries(server.url, token, fetchImpl)
        : await fetchJellyfinLibraries(server.url, token, fetchImpl);
  } catch (error) {
    // The whole server is unreachable/unauthorized: every library row of it
    // carries the static failure code so the UI never shows stale success.
    const code = errorCode(error);
    const existing = await deps.libraryStore.listLibraries(serverId);
    for (const library of existing) {
      await markLibraryError(deps.libraryStore, library.id, code);
    }
    logger.warn({ serverId, code }, 'Media server library discovery failed');
    result.errors = 1;
    return result;
  }

  const existing = await deps.libraryStore.listLibraries(serverId);
  const existingByExternalId = new Map(existing.map((library) => [library.externalId, library]));
  const discoveredByExternalId = new Map(
    discoveredLibraries.map((library) => [library.externalId, library]),
  );

  const toSync: LibraryRow[] = [];
  for (const [externalId, discovered] of discoveredByExternalId) {
    const moduleId = mapContentTypeToModule(server.type, discovered.contentType);
    const found = existingByExternalId.get(externalId);
    if (found) {
      await deps.libraryStore.updateLibrary(found.id, {
        name: discovered.name,
        contentType: discovered.contentType,
        moduleId,
        path: discovered.path,
      });
      toSync.push(found);
    } else {
      toSync.push(
        await deps.libraryStore.insertLibrary({
          mediaServerId: serverId,
          externalId,
          contentType: discovered.contentType,
          moduleId,
          name: discovered.name,
          path: discovered.path,
        }),
      );
    }
  }
  for (const [externalId, row] of existingByExternalId) {
    if (!discoveredByExternalId.has(externalId)) {
      // The section vanished on the server; a full discovery sees deletions.
      await deps.libraryStore.deleteLibrary(row.id);
    }
  }

  for (const library of toSync) {
    result.libraries += 1;
    if (library.moduleId === null) {
      // Photos, home videos, playlists, ...: row kept for the UI, no walk.
      result.skipped += 1;
      continue;
    }
    let outcome: SyncLibraryOutcome;
    try {
      outcome = await syncLibraryRow(library, server, token, deps, logger);
    } catch {
      // syncLibraryRow only rethrows when its own error-marking write failed
      // (database trouble); count it without a second mark.
      result.errors += 1;
      logger.warn({ libraryId: library.id, code: 'internal_error' }, 'Library sync failed');
      continue;
    }
    if (outcome.status === 'synced') {
      result.synced += 1;
    } else {
      result.errors += 1;
    }
  }
  return result;
}

/** Syncs a single library (targeted module.sync job payload). */
export async function syncLibrary(
  libraryId: string,
  deps: LibrarySyncDeps,
  logger: Pick<Logger, 'warn'>,
): Promise<SyncLibraryOutcome> {
  const library = await deps.libraryStore.getLibraryById(libraryId);
  if (!library) {
    logger.warn({ libraryId }, 'Library sync skipped: library not found');
    return { libraryId, status: 'error', code: 'not_found' };
  }
  const server = await deps.mediaServerStore.getById(library.mediaServerId);
  if (!server) {
    // Cascading deletes make this unreachable in practice; guard anyway.
    await markLibraryError(deps.libraryStore, libraryId, 'not_found');
    return { libraryId, status: 'error', code: 'not_found' };
  }
  if (library.moduleId === null) {
    return { libraryId, status: 'skipped' };
  }
  try {
    const token = await resolveToken(server, deps);
    return await syncLibraryRow(library, server, token, deps, logger);
  } catch (error) {
    const code = errorCode(error);
    await markLibraryError(deps.libraryStore, libraryId, code);
    logger.warn({ libraryId, code }, 'Library sync failed');
    return { libraryId, status: 'error', code };
  }
}