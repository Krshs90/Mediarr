import { Router } from 'express';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import { ERROR_RESPONSE, SYNC_JOB_DTO } from '@mediarr/shared';

/**
 * Movie metadata-refresh trigger (issue #36). Same shape as the TV
 * metadata-refresh trigger (#103): admin-only mount, answers 202 with the
 * job id that will run. The fixed dedupe id collapses concurrent triggers
 * into one job (BullMQ jobIds).
 */
const MOVIE_METADATA_REFRESH_JOB_ID = 'movie-metadata-refresh';

export type MovieMetadataRefreshEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
) => Promise<string>;

export function createMoviesMetadataRefreshTrigger(
  enqueueJob: MovieMetadataRefreshEnqueue,
): () => Promise<string> {
  return () =>
    enqueueJob(JOB_NAMES.movieMetadataRefresh, {}, {
      jobId: MOVIE_METADATA_REFRESH_JOB_ID,
      removeOnComplete: true,
      removeOnFail: true,
    });
}

export interface MoviesMetadataRefreshRouteDeps {
  triggerRefresh: () => Promise<string>;
  /** False without a TMDB API key — the job would be a no-op, so say so now. */
  providerConfigured: boolean;
}

export function moviesMetadataRefreshRoutes(deps: MoviesMetadataRefreshRouteDeps): Router {
  const router = Router();
  router.post('/metadata/refresh', async (_req, res, next) => {
    if (!deps.providerConfigured) {
      res.status(503).json(ERROR_RESPONSE.parse({ error: 'provider_not_configured' }));
      return;
    }
    try {
      const jobId = await deps.triggerRefresh();
      res.status(202).json(SYNC_JOB_DTO.parse({ jobId }));
    } catch (error) {
      next(error);
    }
  });
  return router;
}