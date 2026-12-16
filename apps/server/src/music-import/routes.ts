import { Router } from 'express';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import { SYNC_JOB_DTO } from '@mediarr/shared';

/**
 * Music import trigger (issue #160). Same shape as the TV and movie import
 * triggers: admin-only mount, answers 202 with the job id that will run.
 * The fixed dedupe id collapses concurrent triggers into one job (BullMQ
 * jobIds); completed jobs are removed, freeing the id again.
 */
const MUSIC_IMPORT_JOB_ID = 'music-import';

export type MusicImportEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
) => Promise<string>;

export function createMusicImportTrigger(enqueueJob: MusicImportEnqueue): () => Promise<string> {
  return () =>
    enqueueJob(JOB_NAMES.musicImport, {}, {
      jobId: MUSIC_IMPORT_JOB_ID,
      removeOnComplete: true,
      removeOnFail: true,
    });
}

export interface MusicImportRouteDeps {
  triggerImport: () => Promise<string>;
}

export function musicImportRoutes(deps: MusicImportRouteDeps): Router {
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