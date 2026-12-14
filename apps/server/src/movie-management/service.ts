import type { MovieAdminStore } from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class MovieManagementError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'MovieManagementError';
  }
}

export interface MovieManagementServiceDeps {
  store: MovieAdminStore;
}

export interface MovieManagementService {
  setMovieMonitored(
    movieId: string,
    monitored: boolean,
  ): Promise<{ movieId: string; monitored: boolean }>;
  /**
   * Manual identify (issue #38): adopt (or replace) a provider id for a
   * movie. Movies are flat — no provider-created children to purge — so a
   * matched movie re-identifies directly instead of answering the TV
   * flow's already_matched gate (#123/#131). The new match's metadata
   * arrives on the next metadata refresh — no automatic job fires here.
   */
  identifyMovieTmdbId(movieId: string, tmdbId: number): Promise<{ movieId: string; tmdbId: number }>;
}

export function createMovieManagementService(
  deps: MovieManagementServiceDeps,
): MovieManagementService {
  return {
    async setMovieMonitored(movieId, monitored) {
      if (!(await deps.store.setMonitored(movieId, monitored))) {
        throw new MovieManagementError(404, 'movie_not_found');
      }
      return { movieId, monitored };
    },

    async identifyMovieTmdbId(movieId, tmdbId) {
      const movie = await deps.store.getMovie(movieId);
      if (movie === null) {
        throw new MovieManagementError(404, 'movie_not_found');
      }
      if (movie.tmdbId === tmdbId) {
        // Re-identifying to the same provider id is a no-op success.
        return { movieId, tmdbId };
      }
      const outcome = await deps.store.setTmdbId(movieId, tmdbId, movie.tmdbId);
      if (outcome.status === 'set') {
        return { movieId, tmdbId };
      }
      if (outcome.status === 'conflict') {
        throw new MovieManagementError(409, 'tmdb_id_conflict');
      }
      // The guarded write didn't fire: the movie's match changed between
      // the read and the transaction. Re-read to classify — a concurrent
      // write to the same id already left the state right.
      const fresh = await deps.store.getMovie(movieId);
      if (fresh === null) {
        throw new MovieManagementError(404, 'movie_not_found');
      }
      if (fresh.tmdbId === tmdbId) {
        return { movieId, tmdbId };
      }
      // Matched to a different id now: the client should retry the
      // identify — movies allow re-identification, nothing needs a
      // replacement decision first.
      throw new MovieManagementError(409, 'match_changed');
    },
  };
}