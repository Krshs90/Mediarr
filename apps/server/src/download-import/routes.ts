import { Router } from 'express';
import { z } from 'zod';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import {
  DOWNLOAD_IMPORT_LIST_RESPONSE,
  DOWNLOAD_IMPORT_SETTINGS_REQUEST,
  SYNC_JOB_DTO,
} from '@mediarr/shared';
import type { DownloadImportSettingsStore } from './settings.js';
import type { DownloadImportRow, DownloadImportStore } from './store.js';

/**
 * Download-import API (#32): the pipeline's report surface and settings,
 * admin-only global infrastructure like the download clients themselves.
 * Mounted under /api/v1/download-imports in app.ts.
 */

/** Fixed dedupe id: concurrent triggers collapse into one job. */
const DOWNLOAD_IMPORT_JOB_ID = 'download-import';

export type DownloadImportEnqueue = (
  jobName: JobName,
  data: unknown,
  opts?: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: boolean },
) => Promise<string>;

export function createDownloadImportTrigger(
  enqueueJob: DownloadImportEnqueue,
): () => Promise<string> {
  return () =>
    enqueueJob(JOB_NAMES.downloadImport, {}, {
      jobId: DOWNLOAD_IMPORT_JOB_ID,
      removeOnComplete: true,
      removeOnFail: true,
    });
}

const LIST_QUERY = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

function toDto(row: DownloadImportRow) {
  return {
    id: row.id,
    clientId: row.clientId,
    torrentId: row.torrentId,
    name: row.name,
    moduleId: row.moduleId,
    status: row.status,
    reason: row.reason,
    filesImported: row.filesImported,
    filesSkipped: row.filesSkipped,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface DownloadImportRouteDeps {
  store: DownloadImportStore;
  settings: DownloadImportSettingsStore;
  triggerSweep: () => Promise<string>;
}

export function downloadImportRoutes(deps: DownloadImportRouteDeps): Router {
  const router = Router();

  // The report surface: recent import outcomes, newest first.
  router.get('/', async (req, res, next) => {
    try {
      const parsed = LIST_QUERY.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const rows = await deps.store.list(parsed.data.limit);
      res.json(DOWNLOAD_IMPORT_LIST_RESPONSE.parse({ imports: rows.map(toDto) }));
    } catch (error) {
      next(error);
    }
  });

  // Manual sweep trigger: 202 + the job id that will run, the same shape
  // as every other whole-library trigger.
  router.post('/sweep', async (_req, res, next) => {
    try {
      const jobId = await deps.triggerSweep();
      res.status(202).json(SYNC_JOB_DTO.parse({ jobId }));
    } catch (error) {
      next(error);
    }
  });

  router.get('/settings', async (_req, res, next) => {
    try {
      res.json(await deps.settings.getSettings());
    } catch (error) {
      next(error);
    }
  });

  // Partial update: omitted fields keep their stored value; a null file
  // mode clears it (permissions stay untouched).
  router.put('/settings', async (req, res, next) => {
    try {
      const parsed = DOWNLOAD_IMPORT_SETTINGS_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const { mode, fileMode } = parsed.data;
      if (mode !== undefined) {
        await deps.settings.setMode(mode);
      }
      if (fileMode !== undefined) {
        await deps.settings.setFileMode(fileMode);
      }
      res.json(await deps.settings.getSettings());
    } catch (error) {
      next(error);
    }
  });

  return router;
}