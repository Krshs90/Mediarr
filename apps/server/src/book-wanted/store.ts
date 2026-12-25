import { and, asc, eq, inArray, isNotNull, isNull, lt, notExists, notInArray, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Persistence surface for the wanted-book sweep (#176): which books are
 * missing and when the sweep last looked at each. Mirrors the wanted-album
 * store (#161) — but the books library is one level deeper and its files
 * live on the editions, so "missing" is an edition-level check the store
 * answers with EXISTS subqueries. Never-searched books sort first
 * (coalesced to -infinity), then least-recently-searched, then oldest
 * tracked — the same backlog-rotation posture as the other sweeps.
 */
export interface BookWantedRow {
  bookId: string;
  bookTitle: string;
  authorName: string;
  /** The book's author's assigned profile; null → the module's default (#45). */
  authorQualityProfileId: string | null;
  lastWantedSearchAt: Date | null;
}

export interface BookWantedStore {
  /**
   * Missing books eligible for a search: monitored (author AND book, like
   * TV's series and episode, #297), not matched to a
   * synced media-server item and carrying no file — the same missing
   * definition the movie sweep uses (#26's posture: media-item-linked rows
   * are managed by the sync/attribution flow, never auto-searched), lifted
   * to the edition level because the books library's files live on the
   * editions: a book is missing when NO edition has a file_path, and not
   * sync-managed when NO edition has a media_item_id (the #175 import
   * engine writes both columns together). Books have no add-book flow —
   * the import engine is the only row writer — so like music (#161) a
   * file-less book IS the missing state; a book with a file is never
   * re-searched — below-cutoff upgrades stay manual, like #145/#161. Not
   * searched within the cooldown; never-searched books sort first, so a
   * backlog of unmatchable releases can't starve the queue.
   * `excludeIds` are left out before the limit applies: dropped after it,
   * they would keep their place at the front and crowd out the rest (#294).
   */
  listWanted(
    cooldownBefore: Date,
    limit: number,
    excludeIds: ReadonlySet<string>,
  ): Promise<BookWantedRow[]>;
  /** Stamps the search time so the cooldown applies; empty input is a no-op. */
  markSearched(bookIds: string[], at: Date): Promise<void>;
}

export function createBookWantedStore(db: MediarrDb): BookWantedStore {
  const books = schema.bookBooks;
  const authors = schema.bookAuthors;
  const editions = schema.bookEditions;

  return {
    async listWanted(cooldownBefore, limit, excludeIds) {
      return db
        .select({
          bookId: books.id,
          bookTitle: books.title,
          authorName: authors.name,
          authorQualityProfileId: authors.qualityProfileId,
          lastWantedSearchAt: books.lastWantedSearchAt,
        })
        .from(books)
        .innerJoin(authors, eq(books.authorId, authors.id))
        .where(
          and(
            eq(authors.monitored, true),
            eq(books.monitored, true),
            // The missing checks: no edition carries a file, and no edition
            // is linked to a synced media-server item (#26's posture).
            notExists(
              db
                .select({ editionId: editions.id })
                .from(editions)
                .where(and(eq(editions.bookId, books.id), isNotNull(editions.filePath))),
            ),
            notExists(
              db
                .select({ editionId: editions.id })
                .from(editions)
                .where(and(eq(editions.bookId, books.id), isNotNull(editions.mediaItemId))),
            ),
            excludeIds.size > 0 ? notInArray(books.id, [...excludeIds]) : undefined,
            // Cooldown: recently searched books are skipped; NULL (never
            // searched) always qualifies.
            or(
              isNull(books.lastWantedSearchAt),
              lt(books.lastWantedSearchAt, cooldownBefore),
            ),
          ),
        )
        .orderBy(
          sql`coalesce(${books.lastWantedSearchAt}, '-infinity'::timestamptz) ASC`,
          asc(books.createdAt),
        )
        .limit(limit);
    },

    async markSearched(bookIds, at) {
      if (bookIds.length === 0) {
        return;
      }
      await db
        .update(books)
        .set({ lastWantedSearchAt: at })
        .where(inArray(books.id, bookIds));
    },
  };
}