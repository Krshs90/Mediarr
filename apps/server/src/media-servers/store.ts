import { eq, inArray } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { MediaServerHealth, MediaServerType } from '@mediarr/shared';
import { clearModuleFileState } from '../libraries/prune-cleanup.js';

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
   * FK cascades. The module rows linked to the pruned items get their file
   * state cleared first (#277) — the cascades alone would leave stale
   * file_path/quality behind and hide the rows from every "missing"
   * predicate.
   */
  remove(id: string): Promise<boolean>;
  /** Persists (or clears, with null) the last health-check outcome. */
  setHealth(id: string, health: MediaServerHealth | null): Promise<void>;
}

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
      // #277: clear the module file state before the cascades delete the
      // items — once they are gone the FK has nulled the module rows'
      // links, and those rows can no longer be found by item id.
      const libraries = await db
        .select({ id: schema.mediaLibraries.id })
        .from(schema.mediaLibraries)
        .where(eq(schema.mediaLibraries.mediaServerId, id));
      if (libraries.length > 0) {
        const doomed = await db
          .select({ id: schema.mediaItems.id })
          .from(schema.mediaItems)
          .where(
            inArray(
              schema.mediaItems.mediaLibraryId,
              libraries.map((row) => row.id),
            ),
          );
        await clearModuleFileState(
          db,
          doomed.map((row) => row.id),
        );
      }
      const deleted = await db
        .delete(schema.mediaServers)
        .where(eq(schema.mediaServers.id, id))
        .returning();
      return deleted.length > 0;
    },
    async setHealth(id, health) {
      await db
        .update(schema.mediaServers)
        .set({ health })
        .where(eq(schema.mediaServers.id, id));
    },
  };
}