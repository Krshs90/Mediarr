import { eq } from 'drizzle-orm';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';

/**
 * Minimal persistence surface the book-naming service (issue #45) needs —
 * the fourth consumer of the generic `settings` table, following the key
 * convention the episode-naming store (#111) set: dot-namespaced by
 * module. This feature owns 'books.naming-format'. Same test seam as
 * MusicNamingStore in music-naming/store.ts.
 */
export const BOOK_NAMING_FORMAT_KEY = 'books.naming-format';

/** One tracked edition, in the shape the preview renderer needs (#45). */
export interface BookNamingPreviewRow {
  editionId: string;
  authorName: string;
  bookTitle: string;
  year: number | null;
  /** The author's folder on disk; null until a root folder assigns one. */
  authorPath: string | null;
}

export interface BookNamingStore {
  /** The stored format, or null when nothing was ever PUT. */
  getFormat(): Promise<string | null>;
  setFormat(format: string): Promise<void>;
  getEditionPreviewRow(editionId: string): Promise<BookNamingPreviewRow | null>;
}

export function createBookNamingStore(db: MediarrDb): BookNamingStore {
  return {
    async getFormat() {
      const [row] = await db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, BOOK_NAMING_FORMAT_KEY))
        .limit(1);
      if (!row) {
        return null;
      }
      // The value is jsonb and only this service writes it, so a
      // non-string means data corruption, not user error.
      if (typeof row.value !== 'string') {
        throw new StoredDataError(
          `invalid_setting.${BOOK_NAMING_FORMAT_KEY}`,
          'Stored book-naming format is not a string',
        );
      }
      return row.value;
    },

    async setFormat(format) {
      await db
        .insert(schema.settings)
        .values({ key: BOOK_NAMING_FORMAT_KEY, value: format })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: format, updatedAt: new Date() },
        });
    },

    async getEditionPreviewRow(editionId) {
      const [row] = await db
        .select({
          editionId: schema.bookEditions.id,
          authorName: schema.bookAuthors.name,
          bookTitle: schema.bookBooks.title,
          year: schema.bookBooks.year,
          authorPath: schema.bookAuthors.path,
        })
        .from(schema.bookEditions)
        .innerJoin(schema.bookBooks, eq(schema.bookEditions.bookId, schema.bookBooks.id))
        .innerJoin(schema.bookAuthors, eq(schema.bookBooks.authorId, schema.bookAuthors.id))
        .where(eq(schema.bookEditions.id, editionId))
        .limit(1);
      return row ?? null;
    },
  };
}
