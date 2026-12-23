import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { LibraryServerError, type LibraryService } from './service.js';

export interface LibraryRouteDeps {
  service: LibraryService;
}

// Library ids are uuids; validating the param before the service keeps a
// malformed id from reaching Postgres as an invalid-uuid query error
// (issue #291) — the same guard the users and tv-series routes pin.
const LIBRARY_ID_SCHEMA = z.string().uuid();

/**
 * Library API (issue #63). Mounted behind requireAuth + requireAdmin in
 * app.ts, like the rest of media-server management. Sync triggers answer 202
 * with the job id that will run — possibly an already-queued one, since
 * triggers for the same target deduplicate via BullMQ jobIds.
 */
export function libraryRoutes(deps: LibraryRouteDeps): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      res.json(await deps.service.list());
    } catch (error) {
      next(error);
    }
  });

  router.post('/:id/sync', async (req, res, next) => {
    try {
      if (!LIBRARY_ID_SCHEMA.safeParse(req.params.id).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const jobId = await deps.service.triggerLibrary(req.params.id);
      res.status(202).json({ jobId });
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof LibraryServerError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}