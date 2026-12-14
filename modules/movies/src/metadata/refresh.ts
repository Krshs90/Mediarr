import { MovieMetadataError, type MovieMetadataProvider } from './types.js';
import type { MovieMetadataValues, MovieRefreshStore } from './refresh-store.js';

/**
 * Movie metadata refresh (issue #36): fills the provider-sourced columns
 * (overview, poster, missing year, collection membership) for every
 * identified movie, so the collection views have something to group and
 * the library rows carry display metadata.
 *
 * Scope: every movie with a provider id — NOT gated on monitored, unlike
 * the TV refresh (#103). One detail call per movie with no episode
 * explosion behind it, so a movie library can afford the full sweep;
 * the TMDB client's throttle still paces it.
 *
 * Provider values are write-through but never destructive: a null from
 * the provider leaves an existing value alone. That includes collections —
 * a movie TMDB reports without one KEEPS its existing link, because null
 * means "the provider has nothing to say", not "membership removed".
 * The year is backfill-only: the server/filename year (#144) always wins.
 */

export interface MovieMetadataRefreshSummary {
  moviesScanned: number;
  /** Provider answered for the movie (even when every value was null). */
  moviesRefreshed: number;
  /** Provider said the movie is gone, or the provider failed for it. */
  moviesFailed: number;
  /** Rows that received at least one provider value this run. */
  moviesUpdated: number;
  /** New movie_collections rows created this run. */
  collectionsCreated: number;
  /** Movies whose collection link changed to a provider-reported one. */
  moviesCollectionLinked: number;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * TMDB release dates are YYYY-MM-DD strings (or null). Invalid dates are
 * treated as unknown — a wrong year on a movie row is worse than none.
 */
export function toReleaseYear(value: string | null): number | null {
  if (value === null || !DATE_ONLY.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  // Round-trip rejects calendar-invalid dates like 2026-02-30.
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return null;
  }
  return Number(value.slice(0, 4));
}

export async function runMovieMetadataRefresh(
  store: MovieRefreshStore,
  provider: MovieMetadataProvider,
): Promise<MovieMetadataRefreshSummary> {
  const summary: MovieMetadataRefreshSummary = {
    moviesScanned: 0,
    moviesRefreshed: 0,
    moviesFailed: 0,
    moviesUpdated: 0,
    collectionsCreated: 0,
    moviesCollectionLinked: 0,
  };

  const movies = await store.listIdentifiedMovies();
  for (const movie of movies) {
    summary.moviesScanned += 1;
    try {
      const meta = await provider.getMovie(movie.tmdbId);
      if (meta === null) {
        summary.moviesFailed += 1;
        continue;
      }
      // Write-through, never destructive: only non-null provider values
      // touch the row — same rule the TV refresh (#103) pins for episodes.
      const values: MovieMetadataValues = {};
      if (meta.overview !== null) values.overview = meta.overview;
      if (meta.posterUrl !== null) values.posterUrl = meta.posterUrl;
      // The year is backfill-only: the server/filename year (#144) wins.
      if (movie.year === null) {
        const year = toReleaseYear(meta.releaseDate);
        if (year !== null) values.year = year;
      }
      if (meta.collection !== null) {
        let collection = await store.findCollectionByTmdbId(meta.collection.tmdbId);
        if (collection === null) {
          collection = await store.createCollection({
            tmdbId: meta.collection.tmdbId,
            name: meta.collection.name,
          });
          summary.collectionsCreated += 1;
        }
        if (movie.collectionId !== collection.id) {
          values.collectionId = collection.id;
          summary.moviesCollectionLinked += 1;
        }
      }
      if (Object.keys(values).length > 0) {
        await store.updateMovieMetadata(movie.id, values);
        summary.moviesUpdated += 1;
      }
      summary.moviesRefreshed += 1;
    } catch (error) {
      // One movie's provider failure never aborts the sweep — the same
      // isolation pattern as the TV refresh and library-sync jobs.
      // Anything that isn't a provider failure is a bug; fail loudly.
      if (error instanceof MovieMetadataError) {
        summary.moviesFailed += 1;
        continue;
      }
      throw error;
    }
  }

  return summary;
}