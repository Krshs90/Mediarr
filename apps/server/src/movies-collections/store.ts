import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { MovieCollectionSummaryDto } from '@mediarr/shared';

/**
 * Admin mutation surface for collections (issue #36). The user-scoped read
 * view lives on the module router (GET /api/v1/modules/movies/collections);
 * this is the write half behind requireAdmin, kept interface-first so the
 * route is testable without a live Postgres — same split as tv-series.
 */
export interface MovieCollectionAdminStore {
  /** The updated summary row, or null when no such collection exists. */
  setMonitored(
    collectionId: string,
    monitored: boolean,
  ): Promise<MovieCollectionSummaryDto | null>;
}

export function createMovieCollectionAdminStore(db: MediarrDb): MovieCollectionAdminStore {
  return {
    async setMonitored(collectionId, monitored) {
      const [row] = await db
        .update(schema.movieCollections)
        .set({ monitored })
        .where(eq(schema.movieCollections.id, collectionId))
        .returning({
          id: schema.movieCollections.id,
          tmdbId: schema.movieCollections.tmdbId,
          name: schema.movieCollections.name,
          monitored: schema.movieCollections.monitored,
        });
      return row ?? null;
    },
  };
}