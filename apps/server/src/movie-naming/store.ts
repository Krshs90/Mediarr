import { eq } from 'drizzle-orm';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';

/**
 * Minimal persistence surface the movie-naming service (issue #37) needs —
 * the second consumer of the generic `settings` table, following the key
 * convention the episode-naming store (#111) set: dot-namespaced by
 * module. This feature owns 'movies.naming-format'. Same test seam as
 * EpisodeNamingStore in episode-naming/store.ts.
 */
export const MOVIE_NAMING_FORMAT_KEY = 'movies.naming-format';

/** One tracked movie, in the shape the preview renderer needs (#37). */
export interface MovieNamingPreviewRow {
  movieId: string;
  title: string;
  year: number | null;
  /** The movie's folder on disk; null until a root folder assigns one. */
  path: string | null;
}

export interface MovieNamingStore {
  /** The stored format, or null when nothing was ever PUT. */
  getFormat(): Promise<string | null>;
  setFormat(format: string): Promise<void>;
  getMoviePreviewRow(movieId: string): Promise<MovieNamingPreviewRow | null>;
}

export function createMovieNamingStore(db: MediarrDb): MovieNamingStore {
  return {
    async getFormat() {
      const [row] = await db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, MOVIE_NAMING_FORMAT_KEY))
        .limit(1);
      if (!row) {
        return null;
      }
      // The value is jsonb and only this service writes it, so a
      // non-string means data corruption, not user error.
      if (typeof row.value !== 'string') {
        throw new StoredDataError(
          `invalid_setting.${MOVIE_NAMING_FORMAT_KEY}`,
          'Stored movie-naming format is not a string',
        );
      }
      return row.value;
    },

    async setFormat(format) {
      await db
        .insert(schema.settings)
        .values({ key: MOVIE_NAMING_FORMAT_KEY, value: format })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: format, updatedAt: new Date() },
        });
    },

    async getMoviePreviewRow(movieId) {
      const [row] = await db
        .select({
          movieId: schema.movies.id,
          title: schema.movies.title,
          year: schema.movies.year,
          path: schema.movies.path,
        })
        .from(schema.movies)
        .where(eq(schema.movies.id, movieId))
        .limit(1);
      return row ?? null;
    },
  };
}