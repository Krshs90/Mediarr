import { desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { RootFolderModule } from '@mediarr/shared';
import type { TrackedImport } from './failures.js';

/**
 * Persistence surface for download-import tracking (#32) — one row per
 * processed completed torrent. Same test seam as every other store: the
 * pipeline runs against a fake without a live Postgres.
 */
export interface DownloadImportRow {
  id: string;
  clientId: string;
  torrentId: string;
  name: string;
  moduleId: RootFolderModule | null;
  status: 'imported' | 'failed';
  reason: string | null;
  filesImported: number;
  filesSkipped: number;
  /** When this outcome was recorded — a retried failure moves it forward. */
  createdAt: Date;
}

export interface DownloadImportNewRow {
  clientId: string;
  torrentId: string;
  name: string;
  moduleId: RootFolderModule | null;
  status: 'imported' | 'failed';
  reason: string | null;
  filesImported: number;
  filesSkipped: number;
  /** The media servers still have to be asked to scan for this torrent's files (#294). */
  scanPending: boolean;
}

/** A recorded torrent whose media-server scan has not been queued yet (#294). */
export interface PendingScan {
  id: string;
  moduleId: RootFolderModule | null;
}

export interface DownloadImportStore {
  /**
   * Records one torrent's outcome, replacing an earlier failure. null
   * means the (clientId, torrentId) pair is already imported — that
   * verdict is final, whatever a racing sweep concluded.
   */
  record(row: DownloadImportNewRow): Promise<DownloadImportRow | null>;
  /** Newest first — the report surface shows recent activity. */
  list(limit: number): Promise<DownloadImportRow[]>;
  /** One row by id — the manual-retry surface's lookup (#281). */
  get(id: string): Promise<DownloadImportRow | null>;
  /** A client's recorded outcomes by torrent id — the sweep's untracked and retry filters. */
  trackedTorrents(clientId: string): Promise<Map<string, TrackedImport>>;
  /** Torrents that still owe a media-server scan, whichever sweep recorded them (#294). */
  pendingScans(): Promise<PendingScan[]>;
  /** The scans for these rows are queued; empty input is a no-op. */
  clearPendingScans(ids: string[]): Promise<void>;
}

export function createDownloadImportStore(db: MediarrDb): DownloadImportStore {
  return {
    async record(row) {
      const [recorded] = await db
        .insert(schema.downloadImports)
        .values(row)
        .onConflictDoUpdate({
          target: [schema.downloadImports.clientId, schema.downloadImports.torrentId],
          set: {
            name: row.name,
            moduleId: row.moduleId,
            status: row.status,
            reason: row.reason,
            filesImported: row.filesImported,
            filesSkipped: row.filesSkipped,
            // A retry that places nothing must not drop a scan still owed.
            scanPending: sql`${schema.downloadImports.scanPending} or excluded.scan_pending`,
            createdAt: new Date(),
          },
          setWhere: ne(schema.downloadImports.status, 'imported'),
        })
        .returning();
      return recorded ?? null;
    },
    async list(limit) {
      return db
        .select()
        .from(schema.downloadImports)
        .orderBy(desc(schema.downloadImports.createdAt))
        .limit(limit);
    },
    async get(id) {
      const [row] = await db
        .select()
        .from(schema.downloadImports)
        .where(eq(schema.downloadImports.id, id));
      return row ?? null;
    },
    async trackedTorrents(clientId) {
      const rows = await db
        .select({
          torrentId: schema.downloadImports.torrentId,
          status: schema.downloadImports.status,
          reason: schema.downloadImports.reason,
          moduleId: schema.downloadImports.moduleId,
          createdAt: schema.downloadImports.createdAt,
        })
        .from(schema.downloadImports)
        .where(eq(schema.downloadImports.clientId, clientId));
      return new Map(rows.map(({ torrentId, ...outcome }) => [torrentId, outcome]));
    },
    async pendingScans() {
      return db
        .select({ id: schema.downloadImports.id, moduleId: schema.downloadImports.moduleId })
        .from(schema.downloadImports)
        .where(eq(schema.downloadImports.scanPending, true));
    },
    async clearPendingScans(ids) {
      if (ids.length === 0) {
        return;
      }
      await db
        .update(schema.downloadImports)
        .set({ scanPending: false })
        .where(inArray(schema.downloadImports.id, ids));
    },
  };
}