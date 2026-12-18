import { Router } from 'express';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import { SYNC_JOB_DTO } from '@mediarr/shared';

/**
 * Movie re-grade trigger (issue #37). Same shape as the TV re-grade
 * trigger (#110): admin-only mount, answers 202 with the job id that will
 * run. The fixed dedupe id collapses concurrent triggers into one job
 * (BullMQ jobIds); completed jobs are removed, freeing the id again.
 * Profile edits also enqueue this job best-effort (the shared
 * quality-profiles service), so the manual trigger is the recovery path
 * when that enqueue failed.
 */
const MOVIE_REGRADE_JOB_ID = 'movie-regrade';

export type MoviesRegradeEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
) => Promise<string>;

export function createMoviesRegradeTrigger(enqueueJob: MoviesRegradeEnqueue): () => Promise<string> {
  return () =>
    enqueueJob(JOB_NAMES.movieRegrade, {}, {
      jobId: MOVIE_REGRADE_JOB_ID,
      removeOnComplete: true,
      removeOnFail: true,
    });
}

export interface MoviesRegradeRouteDeps {
  triggerRegrade: () => Promise<string>;
}

export function moviesRegradeRoutes(deps: MoviesRegradeRouteDeps): Router {
  const router = Router();
  router.post('/regrade', async (_req, res, next) => {
    try {
      const jobId = await deps.triggerRegrade();
      res.status(202).json(SYNC_JOB_DTO.parse({ jobId }));
    } catch (error) {
      next(error);
    }
  });
  return router;
}