import type { MovieMetadata, MovieMetadataSearchHit } from '@mediarr/shared';

/**
 * Movie metadata source (issue #34). TMDB is the only provider so far; the
 * interface exists so another source can be added later without touching
 * callers — mirroring TvMetadataProvider in the TV module (issue #23).
 *
 * Implementations surface failures as MovieMetadataError with a static
 * reason code — upstream bodies, URLs and the API key never leak into
 * messages, mirroring the media-server client rule in apps/server.
 */
export interface MovieMetadataProvider {
  searchMovies(query: string): Promise<MovieMetadataSearchHit[]>;
  /** Null when TMDB has no movie with that id. */
  getMovie(tmdbId: number): Promise<MovieMetadata | null>;
}

export type MovieMetadataErrorReason =
  | 'unauthorized'
  | 'not_found'
  | 'rate_limited'
  | 'upstream'
  | 'timeout'
  | 'unreachable'
  | 'invalid_response';

export class MovieMetadataError extends Error {
  readonly reason: MovieMetadataErrorReason;

  constructor(reason: MovieMetadataErrorReason) {
    super(`movie metadata provider failure: ${reason}`);
    this.name = 'MovieMetadataError';
    this.reason = reason;
  }
}