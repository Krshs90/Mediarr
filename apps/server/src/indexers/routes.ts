import { Router, type NextFunction, type Response } from 'express';
import { INDEXER_REQUEST, INDEXER_SEARCH_REQUEST } from '@mediarr/shared';
import { listScraperDefinitions } from './definitions/registry.js';
import { IndexerError, type IndexerService } from './service.js';
import type { IndexerSearchService } from './search.js';

export interface IndexerRouteDeps {
  service: IndexerService;
  /** Search fan-out across enabled indexers (issue #78). */
  search: IndexerSearchService;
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

  // Built-in scraper definitions (M17 slice D, #244): code-owned and
  // curated — the settings UI lists them for a scraper indexer's
  // definition picker. Pure static data; no request can fail it.
  router.get('/definitions', (_req, res) => {
    res.json(listScraperDefinitions());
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

  // Fan-out search across the enabled indexers (issue #78): the
  // admin-triggered surface; the TV module consumes the same service
  // in-process via ModuleContext.indexerSearch.
  router.post('/search', async (req, res, next) => {
    try {
      const parsed = INDEXER_SEARCH_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.search.search(parsed.data));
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

  // Manual health check (issue #79): probes the indexer and persists the
  // outcome, which the background sweep and the settings UI (#80) read back
  // through the DTO's health field.
  router.post('/:id/test', async (req, res, next) => {
    try {
      res.json(await deps.service.test(req.params.id));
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