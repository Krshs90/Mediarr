import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { INDEXER_REQUEST, INDEXER_SEARCH_REQUEST, INDEXER_SOLVER_REQUEST } from '@mediarr/shared';
import { listScraperDefinitions } from './definitions/registry.js';
import { IndexerError, normalizeIndexerUrl, type IndexerService } from './service.js';
import type { IndexerSearchService } from './search.js';
import type { IndexerSolverSettingsStore } from './solver.js';

export interface IndexerRouteDeps {
  service: IndexerService;
  /** Search fan-out across enabled indexers (issue #78). */
  search: IndexerSearchService;
  /**
   * FlareSolverr solver settings (M17 slice E, #245) — served as
   * GET/PUT /solver; the same store backs the probe/search composition.
   */
  solver: IndexerSolverSettingsStore;
}

// Indexer ids are uuids; validating the param before the service keeps a
// malformed id from reaching Postgres as an invalid-uuid query error
// (issue #291) — the same guard the users and tv-series routes pin.
const INDEXER_ID_SCHEMA = z.string().uuid();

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

  // FlareSolverr solver settings (M17 slice E, #245): the optional
  // challenge-solving container Cloudflare-protected indexers route
  // through; a null url disables it. Static paths register before the
  // /:id routes so PUT /solver is never read as an id.
  router.get('/solver', async (_req, res, next) => {
    try {
      res.json({ url: await deps.solver.getUrl() });
    } catch (error) {
      next(error);
    }
  });

  router.put('/solver', async (req, res, next) => {
    try {
      const parsed = INDEXER_SOLVER_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const { url } = parsed.data;
      if (url === null) {
        await deps.solver.setUrl(null);
        res.json({ url: null });
        return;
      }
      // The same SSRF posture as indexer URLs (#245): plain http(s), no
      // userinfo, no fragment, no query parameters.
      const normalized = normalizeIndexerUrl(url);
      await deps.solver.setUrl(normalized);
      res.json({ url: normalized });
    } catch (error) {
      respondError(res, next, error);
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
      if (!INDEXER_ID_SCHEMA.safeParse(req.params.id).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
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
      if (!INDEXER_ID_SCHEMA.safeParse(req.params.id).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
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
      if (!INDEXER_ID_SCHEMA.safeParse(req.params.id).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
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