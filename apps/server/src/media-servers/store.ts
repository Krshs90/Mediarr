import { and, eq, isNull } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { MediaServerHealth, MediaServerType } from '@mediarr/shared';

/**
 * Minimal persistence surface the media-server service needs, so credential
 * encryption and validation logic can be tested without a live Postgres
 * (same pattern as SessionStore in auth/sessions.ts).
 */
export interface MediaServerRow {
  id: string;
  name: string;
  type: MediaServerType;
  url: string;
  /** AES-256-GCM ciphertext (base64.iv.base64.tag.base64.data), never plaintext. */
  credential: string | null;
  createdAt: Date;
  /** Last health-check outcome (jsonb); validated against MEDIA_SERVER_HEALTH on read. */
  health: unknown;
}

export interface MediaServerStore {
  list(): Promise<MediaServerRow[]>;
  getById(id: string): Promise<MediaServerRow | null>;
  insert(row: {
    name: string;
    type: MediaServerType;
    url: string;
    credential: string | null;
  }): Promise<MediaServerRow>;
  update(
    id: string,
    patch: { name?: string; type?: MediaServerType; url?: string; credential?: string | null },
  ): Promise<MediaServerRow | null>;
  /**
   * Removes a media server row; its libraries and items go with it via the
   * FK cascades. The linked module rows deliberately keep file_path/quality
   * (#277): disconnecting a server says nothing about the files on disk, and
   * clearing them would make the wanted sweeps re-download owned media.
   */
  remove(id: string): Promise<boolean>;
  /**
   * Persists (or clears, with null) the last health-check outcome. With
   * `probed`, only while the row still holds that configuration: a probe can
   * outlive an edit, and its outcome must not land on the new settings.
   */
  setHealth(
    id: string,
    health: MediaServerHealth | null,
    probed?: ProbedMediaServer,
  ): Promise<void>;
}

/** The fields a probe depends on. */
export type ProbedMediaServer = Pick<MediaServerRow, 'type' | 'url' | 'credential'>;

export function createMediaServerStore(db: MediarrDb): MediaServerStore {
  return {
    async list() {
      return db.select().from(schema.mediaServers);
    },
    async getById(id) {
      const [row] = await db
        .select()
        .from(schema.mediaServers)
        .where(eq(schema.mediaServers.id, id))
        .limit(1);
      return row ?? null;
    },
    async insert(row) {
      const [created] = await db.insert(schema.mediaServers).values(row).returning();
      if (!created) {
        throw new Error('Media server insert returned no row');
      }
      return created;
    },
    async update(id, patch) {
      const [updated] = await db
        .update(schema.mediaServers)
        .set(patch)
        .where(eq(schema.mediaServers.id, id))
        .returning();
      return updated ?? null;
    },
    async remove(id) {
      const deleted = await db
        .delete(schema.mediaServers)
        .where(eq(schema.mediaServers.id, id))
        .returning();
      return deleted.length > 0;
    },
    async setHealth(id, health, probed) {
      const { mediaServers } = schema;
      await db
        .update(mediaServers)
        .set({ health })
        .where(
          and(
            eq(mediaServers.id, id),
            ...(probed === undefined
              ? []
              : [
                  eq(mediaServers.type, probed.type),
                  eq(mediaServers.url, probed.url),
                  probed.credential === null
                    ? isNull(mediaServers.credential)
                    : eq(mediaServers.credential, probed.credential),
                ]),
          ),
        );
    },
  };
}