import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { MEDIA_SERVER_REQUEST } from '@mediarr/shared';
import { LibraryServerError, type LibraryService } from '../libraries/service.js';
import { MediaServerError, type MediaServerService } from './service.js';

export interface MediaServerRouteDeps {
  service: MediaServerService;
  /** Whole-server library sync trigger (issue #63). */
  sync: Pick<LibraryService, 'triggerServer'>;
}

// Media-server ids are uuids; validating the param before the service keeps
// a malformed id from reaching Postgres as an invalid-uuid query error
// (issue #291) — the same guard the users and tv-series routes pin.
const MEDIA_SERVER_ID_SCHEMA = z.string().uuid();

/**
 * Media-server management API. Mounted behind requireAuth + requireAdmin in
 * app.ts, so every route here is admin-only. Credentials never appear in
 * responses; test outcomes are returned as 200 results with static reason
 * codes, not as HTTP errors.
 */
export function mediaServerRoutes(deps: MediaServerRouteDeps): Router {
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
      const parsed = MEDIA_SERVER_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.status(201).json(await deps.service.create(parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  // Test a configuration without saving it.
  router.post('/test', async (req, res, next) => {
    try {
      const parsed = MEDIA_SERVER_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.service.testRequest(parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.put('/:id', async (req, res, next) => {
    try {
      if (!MEDIA_SERVER_ID_SCHEMA.safeParse(req.params.id).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const parsed = MEDIA_SERVER_REQUEST.safeParse(req.body);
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
      if (!MEDIA_SERVER_ID_SCHEMA.safeParse(req.params.id).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      await deps.service.remove(req.params.id);
      res.status(204).end();
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.post('/:id/test', async (req, res, next) => {
    try {
      if (!MEDIA_SERVER_ID_SCHEMA.safeParse(req.params.id).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.service.test(req.params.id));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  // Queues a module.sync job for every library of this server (issue #63).
  router.post('/:id/sync', async (req, res, next) => {
    try {
      if (!MEDIA_SERVER_ID_SCHEMA.safeParse(req.params.id).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const jobId = await deps.sync.triggerServer(req.params.id);
      res.status(202).json({ jobId });
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof MediaServerError || error instanceof LibraryServerError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}