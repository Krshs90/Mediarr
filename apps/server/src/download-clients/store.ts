import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type {
  DownloadClientHealth,
  DownloadClientType,
  RemotePathMapping,
} from '@mediarr/shared';

/**
 * Minimal persistence surface the download-client service needs, so
 * credential encryption and validation logic can be tested without a live
 * Postgres (same pattern as the media-server store).
 */
export interface DownloadClientRow {
  id: string;
  name: string;
  type: DownloadClientType;
  url: string;
  /** HTTP basic-auth username; plain text (not a secret), null when no auth. */
  username: string | null;
  /** AES-256-GCM ciphertext (base64.iv.base64.tag.base64.data), never plaintext. */
  password: string | null;
  createdAt: Date;
  /** Last health-check outcome (jsonb); validated against DOWNLOAD_CLIENT_HEALTH on read. */
  health: unknown;
  /** Seed limits applied at add time (#33); null = no limit. */
  seedRatioLimit: number | null;
  seedLimitMinutes: number | null;
  /** Remote path mappings (#336), jsonb; validated against REMOTE_PATH_MAPPING on read. */
  remotePathMappings: unknown;
}

export interface DownloadClientStore {
  list(): Promise<DownloadClientRow[]>;
  getById(id: string): Promise<DownloadClientRow | null>;
  insert(row: {
    name: string;
    type: DownloadClientType;
    url: string;
    username: string | null;
    password: string | null;
    seedRatioLimit: number | null;
    seedLimitMinutes: number | null;
    remotePathMappings: RemotePathMapping[];
  }): Promise<DownloadClientRow>;
  update(
    id: string,
    patch: {
      name?: string;
      type?: DownloadClientType;
      url?: string;
      username?: string | null;
      password?: string | null;
      seedRatioLimit?: number | null;
      seedLimitMinutes?: number | null;
      remotePathMappings?: RemotePathMapping[];
    },
  ): Promise<DownloadClientRow | null>;
  remove(id: string): Promise<boolean>;
  /** Persists (or clears, with null) the last health-check outcome. */
  setHealth(id: string, health: DownloadClientHealth | null): Promise<void>;
}

export function createDownloadClientStore(db: MediarrDb): DownloadClientStore {
  return {
    async list() {
      return db.select().from(schema.downloadClients);
    },
    async getById(id) {
      const [row] = await db
        .select()
        .from(schema.downloadClients)
        .where(eq(schema.downloadClients.id, id))
        .limit(1);
      return row ?? null;
    },
    async insert(row) {
      const [created] = await db.insert(schema.downloadClients).values(row).returning();
      if (!created) {
        throw new Error('Download client insert returned no row');
      }
      return created;
    },
    async update(id, patch) {
      const [updated] = await db
        .update(schema.downloadClients)
        .set(patch)
        .where(eq(schema.downloadClients.id, id))
        .returning();
      return updated ?? null;
    },
    async remove(id) {
      const deleted = await db
        .delete(schema.downloadClients)
        .where(eq(schema.downloadClients.id, id))
        .returning();
      return deleted.length > 0;
    },
    async setHealth(id, health) {
      await db
        .update(schema.downloadClients)
        .set({ health })
        .where(eq(schema.downloadClients.id, id));
    },
  };
}