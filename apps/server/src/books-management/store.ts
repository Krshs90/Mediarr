import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Persistence surface the books-management service (issue #46) needs, so
 * the mutation logic is testable without a live Postgres — same pattern as
 * MusicAdminStore in music-management/store.ts. Readarr monitors at both
 * levels, so the store writes both tables; no provider-id writes exist
 * for books (OpenLibrary matching happens during import, #175).
 */
export interface BookAdminStore {
  /** Writes the author's monitored flag; false when no such author exists. */
  setAuthorMonitored(id: string, monitored: boolean): Promise<boolean>;
  /** Writes the book's monitored flag; false when no such book exists. */
  setBookMonitored(id: string, monitored: boolean): Promise<boolean>;
}

export function createBooksManagementStore(db: MediarrDb): BookAdminStore {
  return {
    async setAuthorMonitored(id, monitored) {
      const [updated] = await db
        .update(schema.bookAuthors)
        .set({ monitored })
        .where(eq(schema.bookAuthors.id, id))
        .returning({ id: schema.bookAuthors.id });
      return updated !== undefined;
    },

    async setBookMonitored(id, monitored) {
      const [updated] = await db
        .update(schema.bookBooks)
        .set({ monitored })
        .where(eq(schema.bookBooks.id, id))
        .returning({ id: schema.bookBooks.id });
      return updated !== undefined;
    },
  };
}