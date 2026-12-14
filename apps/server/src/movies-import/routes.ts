import { Router } from 'express';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import { SYNC_JOB_DTO } from '@mediarr/shared';

/**
 * Movie import trigger (issue #144). Same shape as the TV import trigger:
 * admin-only mount, answers 202 with the job id that will run. The fixed
 * dedupe id collapses concurrent triggers into one job (BullMQ jobIds);
 * completed jobs are removed, freeing the id again.
 */
const MOVIE_IMPORT_JOB_ID = 'movie-import';

export type MoviesImportEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
) => Promise<string>;

export function createMoviesImportTrigger(enqueueJob: MoviesImportEnqueue): () => Promise<string> {
  return () =>
    enqueueJob(JOB_NAMES.movieImport, {}, {
      jobId: MOVIE_IMPORT_JOB_ID,
      removeOnComplete: true,
      removeOnFail: true,
    });
}

export interface MoviesImportRouteDeps {
  triggerImport: () => Promise<string>;
}

export function moviesImportRoutes(deps: MoviesImportRouteDeps): Router {
  const router = Router();
  router.post('/', async (_req, res, next) => {
    try {
      const jobId = await deps.triggerImport();
      res.status(202).json(SYNC_JOB_DTO.parse({ jobId }));
    } catch (error) {
      next(error);
    }
  });
  return router;
}