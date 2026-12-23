import { eq, isNotNull } from 'drizzle-orm';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';
import { MOVIE_FILE_QUALITY, type MovieFileQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the movie re-grade engine (issue #37) needs,
 * so the sweep is testable without a live Postgres — same pattern as the
 * TV re-grade store (#110). `quality` is raw jsonb; rows are only ever
 * written by the import/re-grade engines, so a parse failure here means
 * data corruption, not user error.
 */

export interface MovieRegradeRow {
  id: string;
  filePath: string;
  /** Stored graded quality; null when the movie was never graded. */
  quality: MovieFileQuality | null;
}

export interface MovieRegradeStore {
  /** Every movie row that has a file path — the re-grade candidates. */
  listMoviesWithFile(): Promise<MovieRegradeRow[]>;
  updateMovieQuality(id: string, quality: MovieFileQuality): Promise<void>;
}

function parseStoredQuality(id: string, value: unknown): MovieFileQuality | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = MOVIE_FILE_QUALITY.safeParse(value);
  if (!parsed.success) {
    throw new StoredDataError(
      'invalid_stored_quality',
      `Movie ${id} has invalid stored quality`,
    );
  }
  return parsed.data;
}

export function createMovieRegradeStore(db: MediarrDb): MovieRegradeStore {
  return {
    async listMoviesWithFile() {
      const rows = await db
        .select({
          id: schema.movies.id,
          filePath: schema.movies.filePath,
          quality: schema.movies.quality,
        })
        .from(schema.movies)
        .where(isNotNull(schema.movies.filePath));
      // isNotNull is a SQL filter, not a TS narrowing; the predicate keeps
      // the store's contract honest without a cast.
      return rows
        .filter((row): row is { id: string; filePath: string; quality: unknown } =>
          row.filePath !== null,
        )
        .map((row) => ({
          id: row.id,
          filePath: row.filePath,
          quality: parseStoredQuality(row.id, row.quality),
        }));
    },

    async updateMovieQuality(id, quality) {
      await db
        .update(schema.movies)
        .set({ quality })
        .where(eq(schema.movies.id, id));
    },
  };
}