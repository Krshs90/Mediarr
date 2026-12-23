import { eq, isNotNull } from 'drizzle-orm';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';
import { BOOK_FILE_QUALITY, type BookFileQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the book re-grade engine (issue #45) needs,
 * so the sweep is testable without a live Postgres — same pattern as the
 * music re-grade store (#41). `quality` is raw jsonb; rows are only ever
 * written by the import/re-grade engines, so a parse failure here means
 * data corruption, not user error.
 */

export interface BookRegradeRow {
  id: string;
  filePath: string;
  /** Stored graded quality; null when the edition was never graded. */
  quality: BookFileQuality | null;
}

export interface BookRegradeStore {
  /** Every edition row that has a file path — the re-grade candidates. */
  listBookEditionsWithFile(): Promise<BookRegradeRow[]>;
  updateEditionQuality(id: string, quality: BookFileQuality): Promise<void>;
}

function parseStoredQuality(id: string, value: unknown): BookFileQuality | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = BOOK_FILE_QUALITY.safeParse(value);
  if (!parsed.success) {
    throw new StoredDataError(
      'invalid_stored_quality',
      `Book edition ${id} has invalid stored quality`,
    );
  }
  return parsed.data;
}

export function createBookRegradeStore(db: MediarrDb): BookRegradeStore {
  return {
    async listBookEditionsWithFile() {
      const rows = await db
        .select({
          id: schema.bookEditions.id,
          filePath: schema.bookEditions.filePath,
          quality: schema.bookEditions.quality,
        })
        .from(schema.bookEditions)
        .where(isNotNull(schema.bookEditions.filePath));
      // isNotNull is a SQL filter, not a TS narrowing; the predicate keeps
      // the store's contract honest without a cast.
      return rows
        .filter(
          (row): row is { id: string; filePath: string; quality: unknown } =>
            row.filePath !== null,
        )
        .map((row) => ({
          id: row.id,
          filePath: row.filePath,
          quality: parseStoredQuality(row.id, row.quality),
        }));
    },

    async updateEditionQuality(id, quality) {
      await db
        .update(schema.bookEditions)
        .set({ quality })
        .where(eq(schema.bookEditions.id, id));
    },
  };
}
