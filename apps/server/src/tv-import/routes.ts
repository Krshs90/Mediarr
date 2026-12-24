import { Router } from 'express';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import { SYNC_JOB_DTO } from '@mediarr/shared';
import { TV_IMPORT_JOB_ID } from '../import-jobs.js';

/**
 * TV import trigger (issue #88). Same shape as the library-sync triggers:
 * admin-only mount, answers 202 with the job id that will run. The fixed
 * dedupe id (#289 — shared with the post-sync chain, so the two paths
 * collapse into one job) collapses concurrent triggers into one job
 * (BullMQ jobIds); completed jobs are removed, freeing the id again.
 */

export type TvImportEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
) => Promise<string>;

export function createTvImportTrigger(enqueueJob: TvImportEnqueue): () => Promise<string> {
  return () =>
    enqueueJob(JOB_NAMES.tvImport, {}, {
      jobId: TV_IMPORT_JOB_ID,
      removeOnComplete: true,
      removeOnFail: true,
    });
}

export interface TvImportRouteDeps {
  triggerImport: () => Promise<string>;
}

export function tvImportRoutes(deps: TvImportRouteDeps): Router {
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