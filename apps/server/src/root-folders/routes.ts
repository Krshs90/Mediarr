import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { ROOT_FOLDER_REQUEST } from '@mediarr/shared';
import { RootFolderError, type RootFolderService } from './service.js';

export interface RootFolderRouteDeps {
  service: RootFolderService;
}

// Root-folder ids are uuids; validating the param before the service keeps
// a malformed id from reaching Postgres as an invalid-uuid query error
// (issue #291) — the same guard the users and tv-series routes pin.
const ROOT_FOLDER_ID_SCHEMA = z.string().uuid();

/**
 * Root-folder management API (issue #22). Mounted behind requireAuth +
 * requireAdmin in app.ts, like the rest of media management configuration.
 * Path conflicts answer 409 with a static code; the request body shape is
 * validated against the shared schema before the service sees it.
 */
export function rootFolderRoutes(deps: RootFolderRouteDeps): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      res.json(await deps.service.list());
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const parsed = ROOT_FOLDER_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.status(201).json(await deps.service.create(parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.put('/:id', async (req, res, next) => {
    try {
      if (!ROOT_FOLDER_ID_SCHEMA.safeParse(req.params.id).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const parsed = ROOT_FOLDER_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.service.update(req.params.id, parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      if (!ROOT_FOLDER_ID_SCHEMA.safeParse(req.params.id).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      await deps.service.remove(req.params.id);
      res.status(204).end();
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof RootFolderError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}