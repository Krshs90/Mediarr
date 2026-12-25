import { and, eq, isNull, ne } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Persistence surface the movie-management service (issue #38) needs, so
 * the mutation logic is testable without a live Postgres — same pattern as
 * TvSeriesAdminStore in tv-series/store.ts.
 */

export interface MovieAdminRow {
  id: string;
  tmdbId: number | null;
  monitored: boolean;
}

/**
 * Outcome of a guarded TMDB-id write (#38): `set` means the new id is
 * stored, `conflict` means another movie holds it, `stale` means the
 * movie's match changed between the read and the transaction.
 */
export type MovieTmdbSetOutcome =
  | { status: 'set' }
  | { status: 'conflict' }
  | { status: 'stale' };

export interface MovieAdminStore {
  getMovie(id: string): Promise<MovieAdminRow | null>;
  /** Writes the monitored flag; false when no such movie exists. */
  setMonitored(id: string, monitored: boolean): Promise<boolean>;
  /**
   * Conflict-checked provider-id write (#38). `previousTmdbId` guards the
   * write: a concurrent re-match between the service's read and this call
   * declines it (`stale`) instead of being clobbered. Re-matching to a
   * DIFFERENT movie also nulls the old match's provider-managed year and
   * collection (#358) — the refresh is year-backfill-only and collection-
   * non-destructive, so neither self-corrects, and the next refresh
   * repopulates them from the new id. A first-time adoption
   * (previousTmdbId null) keeps the file-owned year (#144).
   */
  setTmdbId(
    id: string,
    tmdbId: number,
    previousTmdbId: number | null,
  ): Promise<MovieTmdbSetOutcome>;
}

export function createMovieManagementStore(db: MediarrDb): MovieAdminStore {
  return {
    async getMovie(id) {
      const [row] = await db
        .select({
          id: schema.movies.id,
          tmdbId: schema.movies.tmdbId,
          monitored: schema.movies.monitored,
        })
        .from(schema.movies)
        .where(eq(schema.movies.id, id))
        .limit(1);
      return row ?? null;
    },

    async setMonitored(id, monitored) {
      const [updated] = await db
        .update(schema.movies)
        .set({ monitored })
        .where(eq(schema.movies.id, id))
        .returning({ id: schema.movies.id });
      return updated !== undefined;
    },

    async setTmdbId(id, tmdbId, previousTmdbId) {
      return db.transaction(async (tx) => {
        // Conflict pre-check: the unique index on tmdb_id is the hard
        // guarantee; this select turns the common case into a clean result
        // instead of a constraint violation.
        const [conflict] = await tx
          .select({ id: schema.movies.id })
          .from(schema.movies)
          .where(and(eq(schema.movies.tmdbId, tmdbId), ne(schema.movies.id, id)))
          .limit(1);
        if (conflict !== undefined) {
          return { status: 'conflict' };
        }

        // A re-match onto a DIFFERENT movie must not carry the old match's
        // provider-managed data onto the new one (#358). Year is
        // backfill-only in the refresh and collection is non-destructive
        // write-through, so neither self-corrects — null both here (the
        // next refresh repopulates them from the new id). Overview and
        // poster are write-through and harmless, so they stay. A first-time
        // adoption (previousTmdbId null) keeps the file-owned year (#144);
        // an unchanged id never reaches this write (the service no-ops it).
        const reMatched = previousTmdbId !== null && previousTmdbId !== tmdbId;
        const guard =
          previousTmdbId === null
            ? isNull(schema.movies.tmdbId)
            : eq(schema.movies.tmdbId, previousTmdbId);
        const values: { tmdbId: number; year?: null; collectionId?: null } = { tmdbId };
        if (reMatched) {
          values.year = null;
          values.collectionId = null;
        }
        const [updated] = await tx
          .update(schema.movies)
          .set(values)
          .where(and(eq(schema.movies.id, id), guard))
          .returning({ id: schema.movies.id });
        return updated === undefined ? { status: 'stale' } : { status: 'set' };
      });
    },
  };
}