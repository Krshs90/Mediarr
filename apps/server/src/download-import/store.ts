import { desc, eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { RootFolderModule } from '@mediarr/shared';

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
}

export interface DownloadImportStore {
  /**
   * Records one torrent's outcome. null means the (clientId, torrentId)
   * pair was already tracked — two sweeps racing on the same torrent
   * converge instead of violating the unique constraint.
   */
  insert(row: DownloadImportNewRow): Promise<DownloadImportRow | null>;
  /** Newest first — the report surface shows recent activity. */
  list(limit: number): Promise<DownloadImportRow[]>;
  /** The torrent ids already tracked for a client — the sweep's untracked filter. */
  existingTorrentIds(clientId: string): Promise<Set<string>>;
}

export function createDownloadImportStore(db: MediarrDb): DownloadImportStore {
  return {
    async insert(row) {
      const [created] = await db
        .insert(schema.downloadImports)
        .values(row)
        .onConflictDoNothing({
          target: [schema.downloadImports.clientId, schema.downloadImports.torrentId],
        })
        .returning();
      return created ?? null;
    },
    async list(limit) {
      return db
        .select()
        .from(schema.downloadImports)
        .orderBy(desc(schema.downloadImports.createdAt))
        .limit(limit);
    },
    async existingTorrentIds(clientId) {
      const rows = await db
        .select({ torrentId: schema.downloadImports.torrentId })
        .from(schema.downloadImports)
        .where(eq(schema.downloadImports.clientId, clientId));
      return new Set(rows.map((row) => row.torrentId));
    },
  };
}