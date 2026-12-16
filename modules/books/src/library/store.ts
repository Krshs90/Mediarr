import { eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type MediarrDb } from '@mediarr/db';
import {
  BOOK_FILE_QUALITY,
  BOOK_QUALITY,
  type BookEditionDto,
  type BookFileQuality,
  type BookQuality,
} from '@mediarr/shared';

/**
 * Persistence + serialization surface the books module's reads need — the
 * wanted list (issue #45) for now; the library grid/detail views land with
 * the UI slice (#46), the books counterpart of the music library store
 * (#41/#42). `quality` and the profile allow-lists are raw jsonb
 * (@mediarr/db doesn't depend on @mediarr/shared), so the shapes are
 * validated here — a failure means data corruption, never user error.
 */

export interface BookQualityProfileRow {
  id: string;
  name: string;
  isDefault: boolean;
  qualities: BookQuality[];
  upgradeAllowed: boolean;
  createdAt: Date;
}

/** An edition row joined to its author's profile assignment (#45). */
export interface BookEditionCandidateRow {
  id: string;
  bookId: string;
  editionKey: string | null;
  isbn10: string | null;
  isbn13: string | null;
  format: string | null;
  mediaItemId: string | null;
  filePath: string | null;
  /** Raw jsonb quality slot; serialized via parseBookFileQualityOrNull. */
  quality: unknown;
  /** The author's assigned profile; null → the seeded default. */
  authorQualityProfileId: string | null;
}

export interface BooksLibraryStore {
  /** Every edition row that has a file path — the wanted candidates. */
  listUpgradeCandidateEditions(): Promise<BookEditionCandidateRow[]>;
  /** Every quality profile (#45); the allow-lists are validated here. */
  listQualityProfiles(): Promise<BookQualityProfileRow[]>;
}

/**
 * Serializes the jsonb quality slot: a value that doesn't validate as
 * BOOK_FILE_QUALITY is ungraded (null), never passed through as garbage —
 * the same never-guessed rule the music store pins (#41).
 */
export function parseBookFileQualityOrNull(value: unknown): BookFileQuality | null {
  const graded = BOOK_FILE_QUALITY.safeParse(value);
  return graded.success ? graded.data : null;
}

function parseStoredProfileQualities(id: string, value: unknown): BookQuality[] {
  const parsed = z.array(BOOK_QUALITY).safeParse(value);
  if (!parsed.success) {
    throw new Error(`Book quality profile ${id} has invalid stored qualities`);
  }
  return parsed.data;
}

export function toBookEditionDto(row: BookEditionCandidateRow): BookEditionDto {
  return {
    id: row.id,
    bookId: row.bookId,
    editionKey: row.editionKey,
    isbn10: row.isbn10,
    isbn13: row.isbn13,
    format: row.format,
    mediaItemId: row.mediaItemId,
    filePath: row.filePath,
    quality: parseBookFileQualityOrNull(row.quality),
  };
}

const EDITION_COLUMNS = {
  id: schema.bookEditions.id,
  bookId: schema.bookEditions.bookId,
  editionKey: schema.bookEditions.editionKey,
  isbn10: schema.bookEditions.isbn10,
  isbn13: schema.bookEditions.isbn13,
  format: schema.bookEditions.format,
  mediaItemId: schema.bookEditions.mediaItemId,
  filePath: schema.bookEditions.filePath,
  quality: schema.bookEditions.quality,
} as const;

export function createBooksLibraryStore(db: MediarrDb): BooksLibraryStore {
  return {
    async listUpgradeCandidateEditions() {
      const rows = await db
        .select({
          ...EDITION_COLUMNS,
          authorQualityProfileId: schema.bookAuthors.qualityProfileId,
        })
        .from(schema.bookEditions)
        .innerJoin(schema.bookBooks, eq(schema.bookEditions.bookId, schema.bookBooks.id))
        .innerJoin(schema.bookAuthors, eq(schema.bookBooks.authorId, schema.bookAuthors.id))
        .where(isNotNull(schema.bookEditions.filePath));
      // The candidate row type keeps filePath nullable (the DTO contract),
      // so the SQL filter's output is already type-honest — no cast.
      return rows;
    },

    async listQualityProfiles() {
      const rows = await db.select().from(schema.bookQualityProfiles);
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        isDefault: row.isDefault,
        qualities: parseStoredProfileQualities(row.id, row.qualities),
        upgradeAllowed: row.upgradeAllowed,
        createdAt: row.createdAt,
      }));
    },
  };
}
