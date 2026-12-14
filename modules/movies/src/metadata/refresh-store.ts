import { eq, isNotNull } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Minimal persistence surface the movie metadata-refresh engine (issue
 * #36) needs, so the sweep logic is testable without a live Postgres —
 * same pattern as TvRefreshStore (#103).
 */

/** A movie row the refresh sweep can work with: provider key + mutable columns. */
export interface MovieRefreshRow {
  id: string;
  /** Non-null by construction — the store lists identified movies only. */
  tmdbId: number;
  year: number | null;
  collectionId: string | null;
}

/** A movie_collections row as the engine needs it. */
export interface MovieCollectionRefRow {
  id: string;
  tmdbId: number;
  name: string;
}

/** The provider-sourced columns a run may write; absent keys stay untouched. */
export interface MovieMetadataValues {
  overview?: string;
  posterUrl?: string;
  year?: number;
  collectionId?: string;
}

export interface MovieRefreshStore {
  /** Every movie with a provider id, in title order. */
  listIdentifiedMovies(): Promise<MovieRefreshRow[]>;
  findCollectionByTmdbId(tmdbId: number): Promise<MovieCollectionRefRow | null>;
  createCollection(row: { tmdbId: number; name: string }): Promise<MovieCollectionRefRow>;
  updateMovieMetadata(movieId: string, values: MovieMetadataValues): Promise<void>;
}

export function createMovieRefreshStore(db: MediarrDb): MovieRefreshStore {
  return {
    async listIdentifiedMovies() {
      const rows = await db
        .select({
          id: schema.movies.id,
          tmdbId: schema.movies.tmdbId,
          year: schema.movies.year,
          collectionId: schema.movies.collectionId,
        })
        .from(schema.movies)
        .where(isNotNull(schema.movies.tmdbId))
        .orderBy(schema.movies.title);
      // The isNotNull filter can't narrow the Drizzle row type; the JS
      // filter both enforces it and gives TS the non-null tmdbId.
      return rows
        .filter((row) => row.tmdbId !== null)
        .map((row) => ({
          id: row.id,
          tmdbId: row.tmdbId as number,
          year: row.year,
          collectionId: row.collectionId,
        }));
    },

    async findCollectionByTmdbId(tmdbId) {
      const [row] = await db
        .select({
          id: schema.movieCollections.id,
          tmdbId: schema.movieCollections.tmdbId,
          name: schema.movieCollections.name,
        })
        .from(schema.movieCollections)
        .where(eq(schema.movieCollections.tmdbId, tmdbId))
        .limit(1);
      return row ?? null;
    },

    async createCollection(row) {
      const [created] = await db
        .insert(schema.movieCollections)
        .values({ tmdbId: row.tmdbId, name: row.name })
        .returning({
          id: schema.movieCollections.id,
          tmdbId: schema.movieCollections.tmdbId,
          name: schema.movieCollections.name,
        });
      if (!created) {
        throw new Error('Collection insert returned no row');
      }
      return created;
    },

    async updateMovieMetadata(movieId, values) {
      await db
        .update(schema.movies)
        .set(values)
        .where(eq(schema.movies.id, movieId));
    },
  };
}