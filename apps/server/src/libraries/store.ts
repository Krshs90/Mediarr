import { and, eq, inArray, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { LibrarySyncState } from '@mediarr/shared';
import { clearModuleFileState } from './prune-cleanup.js';
import type { DiscoveredItem } from './types.js';

/**
 * Minimal persistence surface the sync engine (issue #63) needs, so cursor
 * comparison, upsert and prune logic can be tested without a live Postgres
 * (same pattern as MediaServerStore in media-servers/store.ts).
 */
export interface LibraryRow {
  id: string;
  mediaServerId: string;
  externalId: string;
  contentType: string;
  moduleId: string | null;
  name: string;
  path: string | null;
  syncState: LibrarySyncState;
  lastSyncAt: Date | null;
  /** Static reason code only — never an upstream body or URL. */
  lastError: string | null;
  itemCount: number;
}

export interface LibraryInsert {
  mediaServerId: string;
  externalId: string;
  contentType: string;
  moduleId: string | null;
  name: string;
  path: string | null;
}

export interface LibraryPatch {
  name?: string;
  contentType?: string;
  moduleId?: string | null;
  path?: string | null;
  syncState?: LibrarySyncState;
  lastSyncAt?: Date | null;
  lastError?: string | null;
  itemCount?: number;
}

export interface LibraryStore {
  listLibraries(mediaServerId?: string): Promise<LibraryRow[]>;
  getLibraryById(id: string): Promise<LibraryRow | null>;
  findLibrary(mediaServerId: string, externalId: string): Promise<LibraryRow | null>;
  insertLibrary(row: LibraryInsert): Promise<LibraryRow>;
  updateLibrary(id: string, patch: LibraryPatch): Promise<LibraryRow | null>;
  /**
   * Removes a library row; its items go with it via the FK cascade. The
   * module rows linked to the pruned items get their file state cleared
   * first (#277) — the cascade alone would leave stale file_path/quality
   * behind and hide the rows from every "missing" predicate.
   */
  deleteLibrary(id: string): Promise<boolean>;
  /**
   * Stored incremental cursors per item: the server mtime and, for servers
   * that report none (Jellyfin 12.x, issue #97), the listing fingerprint.
   */
  getItemCursors(
    libraryId: string,
  ): Promise<Map<string, { updatedAt: Date | null; changeKey: string | null }>>;
  /** Insert-or-update by (library, externalId); chunks to protect parameters. */
  upsertItems(libraryId: string, items: DiscoveredItem[]): Promise<void>;
  /**
   * Prunes rows whose externalId vanished from a full walk; returns count.
   * The module rows linked to the pruned items get their file state cleared
   * (#277), same as deleteLibrary.
   */
  deleteItems(libraryId: string, externalIds: string[]): Promise<number>;
}

/** Keeps single statements well under the Postgres parameter limit. */
const BATCH_SIZE = 500;

function chunk<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    batches.push(items.slice(i, i + size));
  }
  return batches;
}

export function createLibraryStore(db: MediarrDb): LibraryStore {
  return {
    async listLibraries(mediaServerId) {
      if (mediaServerId) {
        return db
          .select()
          .from(schema.mediaLibraries)
          .where(eq(schema.mediaLibraries.mediaServerId, mediaServerId));
      }
      return db.select().from(schema.mediaLibraries);
    },

    async getLibraryById(id) {
      const [row] = await db
        .select()
        .from(schema.mediaLibraries)
        .where(eq(schema.mediaLibraries.id, id))
        .limit(1);
      return row ?? null;
    },

    async findLibrary(mediaServerId, externalId) {
      const [row] = await db
        .select()
        .from(schema.mediaLibraries)
        .where(
          and(
            eq(schema.mediaLibraries.mediaServerId, mediaServerId),
            eq(schema.mediaLibraries.externalId, externalId),
          ),
        )
        .limit(1);
      return row ?? null;
    },

    async insertLibrary(row) {
      const [created] = await db.insert(schema.mediaLibraries).values(row).returning();
      if (!created) {
        throw new Error('Library insert returned no row');
      }
      return created;
    },

    async updateLibrary(id, patch) {
      const [updated] = await db
        .update(schema.mediaLibraries)
        .set(patch)
        .where(eq(schema.mediaLibraries.id, id))
        .returning();
      return updated ?? null;
    },

    async deleteLibrary(id) {
      // #277: capture the items first — once the library (and its items)
      // are gone the FK has nulled the module rows' links, and those rows
      // can no longer be found by item id.
      const doomed = await db
        .select({ id: schema.mediaItems.id })
        .from(schema.mediaItems)
        .where(eq(schema.mediaItems.mediaLibraryId, id));
      await clearModuleFileState(
        db,
        doomed.map((row) => row.id),
      );
      const deleted = await db
        .delete(schema.mediaLibraries)
        .where(eq(schema.mediaLibraries.id, id))
        .returning();
      return deleted.length > 0;
    },

    async getItemCursors(libraryId) {
      const rows = await db
        .select({
          externalId: schema.mediaItems.externalId,
          updatedAt: schema.mediaItems.updatedAt,
          changeKey: schema.mediaItems.changeKey,
        })
        .from(schema.mediaItems)
        .where(eq(schema.mediaItems.mediaLibraryId, libraryId));
      return new Map(
        rows.map((row) => [row.externalId, { updatedAt: row.updatedAt, changeKey: row.changeKey }]),
      );
    },

    async upsertItems(libraryId, items) {
      for (const batch of chunk(items, BATCH_SIZE)) {
        await db
          .insert(schema.mediaItems)
          .values(
            batch.map((item) => ({
              mediaLibraryId: libraryId,
              externalId: item.externalId,
              title: item.title,
              sortTitle: item.sortTitle,
              contentType: item.contentType,
              year: item.year,
              guid: item.guid,
              thumbKey: item.thumbKey,
              addedAt: item.addedAt,
              updatedAt: item.updatedAt,
              changeKey: item.changeKey,
              details: item.details,
            })),
          )
          .onConflictDoUpdate({
            target: [schema.mediaItems.mediaLibraryId, schema.mediaItems.externalId],
            set: {
              title: sql`excluded.title`,
              sortTitle: sql`excluded.sort_title`,
              contentType: sql`excluded.content_type`,
              year: sql`excluded.year`,
              guid: sql`excluded.guid`,
              thumbKey: sql`excluded.thumb_key`,
              addedAt: sql`excluded.added_at`,
              updatedAt: sql`excluded.updated_at`,
              changeKey: sql`excluded.change_key`,
              details: sql`excluded.details`,
            },
          });
      }
    },

    async deleteItems(libraryId, externalIds) {
      let deleted = 0;
      for (const batch of chunk(externalIds, BATCH_SIZE)) {
        // #277: the file-state clear must happen before the delete — the
        // FK nulled the module rows' links the moment the items went away.
        const doomed = await db
          .select({ id: schema.mediaItems.id })
          .from(schema.mediaItems)
          .where(
            and(
              eq(schema.mediaItems.mediaLibraryId, libraryId),
              inArray(schema.mediaItems.externalId, batch),
            ),
          );
        await clearModuleFileState(
          db,
          doomed.map((row) => row.id),
        );
        const removed = await db
          .delete(schema.mediaItems)
          .where(
            and(
              eq(schema.mediaItems.mediaLibraryId, libraryId),
              inArray(schema.mediaItems.externalId, batch),
            ),
          )
          .returning({ id: schema.mediaItems.id });
        deleted += removed.length;
      }
      return deleted;
    },
  };
}