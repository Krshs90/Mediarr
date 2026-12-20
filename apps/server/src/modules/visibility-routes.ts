import { Router, type Request, type Response } from 'express';
import { MODULE_VISIBILITY_REQUEST, MODULE_VISIBILITY_RESPONSE } from '@mediarr/shared';
import { requireAdmin } from '../auth/middleware.js';
import type { ModuleVisibilityStore } from './visibility.js';

export interface ModuleVisibilityRouteDeps {
  store: ModuleVisibilityStore;
}

/**
 * Module visibility API (#166): the global hidden-module list. Mounted at
 * /api/v1/modules/visibility behind requireAuth in app.ts — every signed-in
 * user reads it (the web renders its navigation, dashboard cards and
 * settings tabs from it), while the PUT re-applies requireAdmin
 * route-locally: which modules an instance surfaces is infrastructure
 * configuration, not user content. The exact path is registered ahead of
 * the trailing /modules/:id mount loop so it wins over a module-id match.
 */
export function moduleVisibilityRoutes(deps: ModuleVisibilityRouteDeps): Router {
  const router = Router();

  router.get('/', async (_req: Request, res: Response, next) => {
    try {
      res.json(MODULE_VISIBILITY_RESPONSE.parse({ hidden: await deps.store.getHidden() }));
    } catch (error) {
      next(error);
    }
  });

  // Whole-list replacement: the web sends the toggled list, the server
  // dedupes it (Set keeps first-seen order) and stores the result.
  router.put('/', requireAdmin, async (req: Request, res: Response, next) => {
    try {
      const parsed = MODULE_VISIBILITY_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const hidden = [...new Set(parsed.data.hidden)];
      await deps.store.setHidden(hidden);
      res.json(MODULE_VISIBILITY_RESPONSE.parse({ hidden }));
    } catch (error) {
      next(error);
    }
  });

  return router;
}