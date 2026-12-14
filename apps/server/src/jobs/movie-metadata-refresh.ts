import {
  runMovieMetadataRefresh,
  type MovieMetadataProvider,
  type MovieMetadataRefreshSummary,
  type MovieRefreshStore,
} from '@mediarr/module-movies';

export type MovieMetadataRefreshRunResult =
  | { status: 'refreshed'; summary: MovieMetadataRefreshSummary }
  | { status: 'provider_not_configured' };

/**
 * Runs one movie.metadata-refresh job (issue #36). Without a TMDB API key
 * the job is a logged no-op rather than a failure — the same posture as
 * the TV refresh job (#103). There is deliberately no daily scheduler for
 * movies: movie metadata carries no temporal component (the TV sweep
 * exists for passing air dates), so the manual trigger is the surface.
 */
export async function runMovieMetadataRefreshJob(
  store: MovieRefreshStore,
  provider: MovieMetadataProvider | null,
): Promise<MovieMetadataRefreshRunResult> {
  if (provider === null) {
    return { status: 'provider_not_configured' };
  }
  return { status: 'refreshed', summary: await runMovieMetadataRefresh(store, provider) };
}