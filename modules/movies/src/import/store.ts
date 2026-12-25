import { and, eq, isNull, ne } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { MovieFileQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the movie import engine (issue #144) needs,
 * so attribution logic is testable without a live Postgres — same pattern
 * as TvImportStore in the TV module.
 */

/** A synced movie item (media_items joined to a 'movies' media library). */
export interface MovieImportItemRow {
  id: string;
  title: string;
  /** Server-reported production year; null when the server has none. */
  year: number | null;
  /** Walker details (issue #86 contract); `details` is jsonb, so unknown. */
  details: Record<string, unknown> | null;
}

export interface MovieRow {
  id: string;
  /** TMDB provider id — null until the library learns it; import backfills it (#357). */
  tmdbId: number | null;
  /** Tracked year — the engine uses it to break title ties (remakes). */
  year: number | null;
  /** The synced item the row is linked to — recognizes a re-identified or
   *  year-corrected movie on re-import; null when unlinked. */
  mediaItemId: string | null;
}

export interface MovieFileWrite {
  movieId: string;
  mediaItemId: string;
  filePath: string;
  /** Graded filename quality (#144); null when no tokens parse. */
  quality: MovieFileQuality | null;
}

export interface MovieImportStore {
  /** Every movie item under libraries mapped to the 'movies' module. */
  listMovieItems(): Promise<MovieImportItemRow[]>;
  findMovieByTmdbId(tmdbId: number): Promise<MovieRow | null>;
  /** All exact-title matches — the engine breaks ties by year, never guesses. */
  findMoviesByTitle(title: string): Promise<MovieRow[]>;
  createMovie(row: {
    title: string;
    tmdbId: number | null;
    year: number | null;
  }): Promise<MovieRow>;
  /** Writes the file state onto an existing movie row. */
  updateMovieFile(write: MovieFileWrite): Promise<void>;
  /**
   * Fills a TMDB id the row lacks (#357): set-when-null, so a refresh or
   * manual edit that set the id first is never overwritten. Returns false —
   * without writing — when another row already holds the id (tmdb_id is
   * UNIQUE; a collision would crash the run instead of being skipped).
   */
  backfillMovieTmdbId(movieId: string, tmdbId: number): Promise<boolean>;
}

/** The columns behind a MovieRow, shared by every read and the insert. */
const MOVIE_ROW = {
  id: schema.movies.id,
  tmdbId: schema.movies.tmdbId,
  year: schema.movies.year,
  mediaItemId: schema.movies.mediaItemId,
};

export function createMovieImportStore(db: MediarrDb): MovieImportStore {
  return {
    async listMovieItems() {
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
            eq(schema.mediaLibraries.moduleId, 'movies'),
          ),
        )
        .where(eq(schema.mediaItems.contentType, 'movie'));
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        year: row.year,
        details: (row.details ?? null) as Record<string, unknown> | null,
      }));
    },

    async findMovieByTmdbId(tmdbId) {
      const [row] = await db
        .select(MOVIE_ROW)
        .from(schema.movies)
        .where(eq(schema.movies.tmdbId, tmdbId))
        .limit(1);
      return row ?? null;
    },

    async findMoviesByTitle(title) {
      return db
        .select(MOVIE_ROW)
        .from(schema.movies)
        .where(eq(schema.movies.title, title));
    },

    async createMovie(row) {
      const [created] = await db
        .insert(schema.movies)
        .values({ title: row.title, tmdbId: row.tmdbId, year: row.year })
        .returning(MOVIE_ROW);
      if (!created) {
        throw new Error('Movie insert returned no row');
      }
      return created;
    },

    async updateMovieFile(write) {
      await db
        .update(schema.movies)
        .set({
          mediaItemId: write.mediaItemId,
          filePath: write.filePath,
          quality: write.quality,
        })
        .where(eq(schema.movies.id, write.movieId));
    },

    async backfillMovieTmdbId(movieId, tmdbId) {
      // Conflict check first: tmdb_id is UNIQUE, and two title-only rows can
      // both end up matching the same provider entry — a second adoption must
      // skip, not crash the run (mirrors the TV adoptSeriesTmdbId collision
      // skip from #278).
      const [conflict] = await db
        .select({ id: schema.movies.id })
        .from(schema.movies)
        .where(and(eq(schema.movies.tmdbId, tmdbId), ne(schema.movies.id, movieId)))
        .limit(1);
      if (conflict !== undefined) {
        return false;
      }
      // The isNull guard keeps a concurrent or manual assignment from being
      // overwritten — a backfill only fills a gap, never rewrites an id.
      const [updated] = await db
        .update(schema.movies)
        .set({ tmdbId })
        .where(and(eq(schema.movies.id, movieId), isNull(schema.movies.tmdbId)))
        .returning({ id: schema.movies.id });
      return updated !== undefined;
    },
  };
}