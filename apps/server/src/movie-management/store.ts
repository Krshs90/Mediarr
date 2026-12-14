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
   * declines it (`stale`) instead of being clobbered. Unlike the TV
   * replacement (#131) there is no purge — movies are flat, so the write
   * only touches tmdb_id.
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

        // Guarded write: the previous-match guard makes a concurrent
        // re-match decline the write. Only tmdb_id is touched — the
        // provider-managed display columns (overview, poster, year,
        // collection) follow the refresh contract: write-through on the
        // next metadata refresh, year backfill-only (#144).
        const guard =
          previousTmdbId === null
            ? isNull(schema.movies.tmdbId)
            : eq(schema.movies.tmdbId, previousTmdbId);
        const [updated] = await tx
          .update(schema.movies)
          .set({ tmdbId })
          .where(and(eq(schema.movies.id, id), guard))
          .returning({ id: schema.movies.id });
        return updated === undefined ? { status: 'stale' } : { status: 'set' };
      });
    },
  };
}