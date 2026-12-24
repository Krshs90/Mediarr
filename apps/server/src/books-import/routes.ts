import { Router } from 'express';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import { SYNC_JOB_DTO } from '@mediarr/shared';
import { BOOKS_IMPORT_JOB_ID } from '../import-jobs.js';

/**
 * Books import trigger (issue #175). Same shape as the TV, movie and music
 * import triggers: admin-only mount, answers 202 with the job id that will
 * run. The fixed dedupe id (#289 — shared with the post-sync chain, so the
 * two paths collapse into one job) collapses concurrent triggers into one
 * job (BullMQ jobIds); completed jobs are removed, freeing the id again.
 */

export type BooksImportEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
) => Promise<string>;

export function createBooksImportTrigger(enqueueJob: BooksImportEnqueue): () => Promise<string> {
  return () =>
    enqueueJob(JOB_NAMES.booksImport, {}, {
      jobId: BOOKS_IMPORT_JOB_ID,
      removeOnComplete: true,
      removeOnFail: true,
    });
}

export interface BooksImportRouteDeps {
  triggerImport: () => Promise<string>;
}

export function booksImportRoutes(deps: BooksImportRouteDeps): Router {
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