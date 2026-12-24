import { Router } from 'express';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import { SYNC_JOB_DTO } from '@mediarr/shared';
import {
  MOVIE_IMPORT_DEDUPE_ID,
  moduleImportJobOptions,
  type ModuleImportJobOptions,
} from '../import-jobs.js';

/**
 * Movie import trigger (issue #144). Same shape as the TV import trigger:
 * admin-only mount, answers 202 with the job id that will run. The fixed
 * dedupe id (#289 — shared with the post-sync chain) collapses a trigger
 * into an import that is still waiting; one that meets a running import
 * queues a single follow-up run. Finished jobs are removed, freeing the id
 * again.
 */
export type MoviesImportEnqueue = (
  jobName: JobName,
  data: unknown,
  opts: ModuleImportJobOptions,
) => Promise<string>;

export function createMoviesImportTrigger(enqueueJob: MoviesImportEnqueue): () => Promise<string> {
  return () =>
    enqueueJob(JOB_NAMES.movieImport, {}, moduleImportJobOptions(MOVIE_IMPORT_DEDUPE_ID));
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