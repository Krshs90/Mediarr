import { and, eq, exists, isNotNull, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { schema, type MediarrDb } from '@mediarr/db';
import type { BookFileQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the books import engine (issue #175) needs,
 * so attribution logic is testable without a live Postgres — same pattern
 * as MusicImportStore in the music module and MovieImportStore in movies.
 */

/** A synced book item (media_items joined to a 'books' media library). */
export interface BooksImportItemRow {
  id: string;
  title: string;
  /** Server-reported publication year; null when the server has none. */
  year: number | null;
  /** Walker details (issue #86 contract); `details` is jsonb, so unknown. */
  details: Record<string, unknown> | null;
}

export interface BookAuthorRow {
  id: string;
  name: string;
}

export interface BookRow {
  id: string;
  authorId: string;
  title: string;
  /** Tracked year — the engine uses it to break title ties. */
  year: number | null;
}

/** A book reference an ISBN resolves to (the edition's parent chain). */
export interface BookRefByIsbn {
  bookId: string;
  authorId: string;
}

export interface BookEditionWrite {
  bookId: string;
  mediaItemId: string;
  filePath: string;
  /** Extension-derived format token; null when the extension doesn't parse. */
  format: string | null;
  /** Graded quality from the file extension (#45); null when unparseable. */
  quality: BookFileQuality | null;
  isbn10: string | null;
  isbn13: string | null;
}

export interface BooksImportStore {
  /** Every book item under libraries mapped to the 'books' module. */
  listBookItems(): Promise<BooksImportItemRow[]>;
  findAuthorByName(name: string): Promise<BookAuthorRow | null>;
  createAuthor(row: { name: string }): Promise<BookAuthorRow>;
  /** Distinct books tracked under an ISBN (either column), with their
   *  author — the engine attributes only when exactly one book carries it;
   *  dirty data repeats ISBNs, so ties fall through to filename attribution. */
  findBookRefsByIsbn(isbn13: string | null, isbn10: string | null): Promise<BookRefByIsbn[]>;
  /** All exact-title matches under one author — the engine breaks ties by
   *  year, never guesses. */
  findBooksByTitle(authorId: string, title: string): Promise<BookRow[]>;
  createBook(row: { authorId: string; title: string; year: number | null }): Promise<BookRow>;
  /** Insert-or-refresh the edition linked to one media item; re-imports
   *  update the same row instead of duplicating. */
  upsertEdition(write: BookEditionWrite): Promise<void>;
  /**
   * The edition currently linked to one media item, with its book (#293):
   * the engine reads this BEFORE upserting, so a re-link that moves an
   * edition from one book to another is visible — the old book may end up
   * empty and gets pruned after the run.
   */
  findEditionByMediaItem(mediaItemId: string): Promise<{ id: string; bookId: string } | null>;
  /** How many editions a book still carries (#293) — the prune gate. */
  countEditionsForBook(bookId: string): Promise<number>;
  /**
   * Deletes a book row (#293); its editions go with it via the FK cascade
   * — the engine only calls this for books the run just emptied.
   */
  deleteBook(id: string): Promise<boolean>;
  /**
   * Deletes superseded edition shells (#293): rows with neither a
   * media-item link nor an OpenLibrary editionKey that a linked edition
   * replaces — one of the same book, or one at the same file path. Returns
   * the book of each deleted row, one entry per row. A shell nothing
   * replaces stays: its file path is what keeps the wanted sweep from
   * re-downloading the book after a server is removed or a file renamed.
   */
  deleteSupersededEditionShells(): Promise<string[]>;
}

export function createBooksImportStore(db: MediarrDb): BooksImportStore {
  return {
    async listBookItems() {
      const rows = await db
        .select({
          id: schema.mediaItems.id,
          title: schema.mediaItems.title,
          year: schema.mediaItems.year,
          details: schema.mediaItems.details,
        })
        .from(schema.mediaItems)
        .innerJoin(
          schema.mediaLibraries,
          and(
            eq(schema.mediaItems.mediaLibraryId, schema.mediaLibraries.id),
            eq(schema.mediaLibraries.moduleId, 'books'),
          ),
        )
        .where(eq(schema.mediaItems.contentType, 'book'));
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        year: row.year,
        details: (row.details ?? null) as Record<string, unknown> | null,
      }));
    },

    async findAuthorByName(name) {
      const [row] = await db
        .select({ id: schema.bookAuthors.id, name: schema.bookAuthors.name })
        .from(schema.bookAuthors)
        .where(eq(schema.bookAuthors.name, name))
        .limit(1);
      return row ?? null;
    },

    async createAuthor(row) {
      const [created] = await db
        .insert(schema.bookAuthors)
        .values({ name: row.name })
        .returning({ id: schema.bookAuthors.id, name: schema.bookAuthors.name });
      if (!created) {
        throw new Error('Book author insert returned no row');
      }
      return created;
    },

    async findBookRefsByIsbn(isbn13, isbn10) {
      const conditions = [];
      if (isbn13 !== null) {
        conditions.push(eq(schema.bookEditions.isbn13, isbn13));
      }
      if (isbn10 !== null) {
        conditions.push(eq(schema.bookEditions.isbn10, isbn10));
      }
      if (conditions.length === 0) {
        return [];
      }
      const rows = await db
        .selectDistinct({
          bookId: schema.bookEditions.bookId,
          authorId: schema.bookBooks.authorId,
        })
        .from(schema.bookEditions)
        .innerJoin(
          schema.bookBooks,
          eq(schema.bookEditions.bookId, schema.bookBooks.id),
        )
        .where(conditions.length === 1 ? conditions[0] : or(...conditions));
      return rows;
    },

    async findBooksByTitle(authorId, title) {
      return db
        .select({
          id: schema.bookBooks.id,
          authorId: schema.bookBooks.authorId,
          title: schema.bookBooks.title,
          year: schema.bookBooks.year,
        })
        .from(schema.bookBooks)
        .where(and(eq(schema.bookBooks.authorId, authorId), eq(schema.bookBooks.title, title)));
    },

    async createBook(row) {
      const [created] = await db
        .insert(schema.bookBooks)
        .values({
          authorId: row.authorId,
          title: row.title,
          year: row.year,
        })
        .returning({
          id: schema.bookBooks.id,
          authorId: schema.bookBooks.authorId,
          title: schema.bookBooks.title,
          year: schema.bookBooks.year,
        });
      if (!created) {
        throw new Error('Book insert returned no row');
      }
      return created;
    },

    async upsertEdition(write) {
      // No unique index on mediaItemId (the link is set-null by design), so
      // the upsert is find-then-write; the fixed dedupe jobId keeps one
      // import job running at a time, so the read-then-write is safe here.
      const [existing] = await db
        .select({ id: schema.bookEditions.id })
        .from(schema.bookEditions)
        .where(eq(schema.bookEditions.mediaItemId, write.mediaItemId))
        .limit(1);
      if (existing !== undefined) {
        await db
          .update(schema.bookEditions)
          .set({
            // The link and path are the item's current facts — they always
            // refresh (an ISBN correction re-links the edition to its book).
            bookId: write.bookId,
            filePath: write.filePath,
            // The grade follows the file's current extension (#45) — like
            // the music upsert (#41) it always refreshes: an unparseable
            // extension re-imports as ungraded rather than keeping a stale
            // grade. The grade is derived from the path, so it mirrors the
            // path exactly; the server facts below keep fill-never-wipe.
            quality: write.quality,
            // Server facts refresh when present; holes fill, never wipe —
            // a re-sync without providerIds keeps the tracked ISBN/format.
            ...(write.format !== null ? { format: write.format } : {}),
            ...(write.isbn10 !== null ? { isbn10: write.isbn10 } : {}),
            ...(write.isbn13 !== null ? { isbn13: write.isbn13 } : {}),
          })
          .where(eq(schema.bookEditions.id, existing.id));
        return;
      }
      await db.insert(schema.bookEditions).values({
        bookId: write.bookId,
        mediaItemId: write.mediaItemId,
        filePath: write.filePath,
        format: write.format,
        isbn10: write.isbn10,
        isbn13: write.isbn13,
        // Quality (#45): the extension grades at import — an unparseable
        // extension stays null, never guessed (the regrade job re-grades
        // existing rows, like music's #41).
        quality: write.quality,
      });
    },

    async findEditionByMediaItem(mediaItemId) {
      const [row] = await db
        .select({ id: schema.bookEditions.id, bookId: schema.bookEditions.bookId })
        .from(schema.bookEditions)
        .where(eq(schema.bookEditions.mediaItemId, mediaItemId))
        .limit(1);
      return row ?? null;
    },

    async countEditionsForBook(bookId) {
      const rows = await db
        .select({ id: schema.bookEditions.id })
        .from(schema.bookEditions)
        .where(eq(schema.bookEditions.bookId, bookId));
      return rows.length;
    },

    async deleteBook(id) {
      const deleted = await db
        .delete(schema.bookBooks)
        .where(eq(schema.bookBooks.id, id))
        .returning({ id: schema.bookBooks.id });
      return deleted.length > 0;
    },

    async deleteSupersededEditionShells() {
      const linked = alias(schema.bookEditions, 'linked_editions');
      const deleted = await db
        .delete(schema.bookEditions)
        .where(
          and(
            isNull(schema.bookEditions.mediaItemId),
            isNull(schema.bookEditions.editionKey),
            exists(
              db
                .select({ id: linked.id })
                .from(linked)
                .where(
                  and(
                    isNotNull(linked.mediaItemId),
                    or(
                      eq(linked.bookId, schema.bookEditions.bookId),
                      eq(linked.filePath, schema.bookEditions.filePath),
                    ),
                  ),
                ),
            ),
          ),
        )
        .returning({ bookId: schema.bookEditions.bookId });
      return deleted.map((row) => row.bookId);
    },
  };
}
