import { and, asc, eq, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Persistence surface for the wanted-movie sweep (#145): which movies are
 * missing (monitored, no file) and when the sweep last looked at each.
 * Mirrors the wanted-episode store (#29) — movies are flat, so there is no
 * season/episode join and no air-date ordering (createdAt is the tracked
 * order). Same test seam as every other store — the sweep runs against a
 * fake without a live Postgres.
 */
export interface MovieWantedRow {
  movieId: string;
  title: string;
  year: number | null;
  /** The movie's assigned profile; null → the module's default. */
  qualityProfileId: string | null;
  lastWantedSearchAt: Date | null;
}

export interface MovieWantedStore {
  /**
   * Missing movies eligible for a search: monitored, no file on disk and
   * no synced media-server item — the same missing definition the TV
   * sweep uses (#26's posture: media-item-linked rows are managed by the
   * sync/attribution flow, never auto-searched) — and not searched within
   * the cooldown. Never-searched movies sort first (coalesced to
   * -infinity), then least-recently-searched, then oldest tracked — a
   * backlog of unmatchable releases can't starve the queue.
   * `excludeIds` are left out before the limit applies: dropped after it,
   * they would keep their place at the front and crowd out the rest (#294).
   */
  listWanted(
    cooldownBefore: Date,
    limit: number,
    excludeIds: ReadonlySet<string>,
  ): Promise<MovieWantedRow[]>;
  /** Stamps the search time so the cooldown applies; empty input is a no-op. */
  markSearched(movieIds: string[], at: Date): Promise<void>;
}

export function createMovieWantedStore(db: MediarrDb): MovieWantedStore {
  const movies = schema.movies;

  return {
    async listWanted(cooldownBefore, limit, excludeIds) {
      return db
        .select({
          movieId: movies.id,
          title: movies.title,
          year: movies.year,
          qualityProfileId: movies.qualityProfileId,
          lastWantedSearchAt: movies.lastWantedSearchAt,
        })
        .from(movies)
        .where(
          and(
            eq(movies.monitored, true),
            isNull(movies.filePath),
            isNull(movies.mediaItemId),
            excludeIds.size > 0 ? notInArray(movies.id, [...excludeIds]) : undefined,
            // Cooldown: recently searched movies are skipped; NULL (never
            // searched) always qualifies.
            or(
              isNull(movies.lastWantedSearchAt),
              lt(movies.lastWantedSearchAt, cooldownBefore),
            ),
          ),
        )
        .orderBy(
          sql`coalesce(${movies.lastWantedSearchAt}, '-infinity'::timestamptz) ASC`,
          asc(movies.createdAt),
        )
        .limit(limit);
    },

    async markSearched(movieIds, at) {
      if (movieIds.length === 0) {
        return;
      }
      await db
        .update(movies)
        .set({ lastWantedSearchAt: at })
        .where(inArray(movies.id, movieIds));
    },
  };
}