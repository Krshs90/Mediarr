import { Router, type NextFunction, type Response } from 'express';
import { INDEXER_REQUEST } from '@mediarr/shared';
import { IndexerError, type IndexerService } from './service.js';

export interface IndexerRouteDeps {
  service: IndexerService;
}

/**
 * Indexer configuration API (issue #76). Mounted behind requireAuth +
 * requireAdmin in app.ts, so every route here is admin-only. API keys never
 * appear in responses; the search service (#78) decrypts them server-side.
 */
export function indexerRoutes(deps: IndexerRouteDeps): Router {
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
      const parsed = INDEXER_REQUEST.safeParse(req.body);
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
      const parsed = INDEXER_REQUEST.safeParse(req.body);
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
      await deps.service.remove(req.params.id);
      res.status(204).end();
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof IndexerError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}