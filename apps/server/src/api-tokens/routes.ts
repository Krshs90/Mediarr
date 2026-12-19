import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { CREATE_API_TOKEN_REQUEST } from '@mediarr/shared';
import { ApiTokenError, type ApiTokenService } from './service.js';

export interface ApiTokenRouteDeps {
  service: ApiTokenService;
}

// Token ids are DB-generated UUIDs — validating the path param before the
// service keeps request data out of the ownership guard (same convention as
// the user routes, issue #53).
const TOKEN_PARAM = z.object({ id: z.string().uuid() });

// GET /api/v1/auth/tokens?scope=… — "all" is the admin oversight listing.
const LIST_QUERY = z.object({ scope: z.enum(['own', 'all']).optional() });

/**
 * API token management (issue #215). Mounted behind requireAuth in app.ts:
 * every user manages their own tokens; admins additionally get the
 * ?scope=all oversight listing and may revoke any token.
 */
export function apiTokenRoutes(deps: ApiTokenRouteDeps): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const parsed = LIST_QUERY.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      // requireAuth guarantees a session; the fallbacks are defense in
      // depth that can never grant access — an empty owner id owns no
      // tokens and 'user' is the lower role.
      const actor = {
        userId: req.session?.userId ?? '',
        role: req.session?.role ?? 'user',
      };
      res.json(await deps.service.list(actor, parsed.data.scope ?? 'own'));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const parsed = CREATE_API_TOKEN_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      // Unlike the read routes, the acting identity becomes stored row data
      // here, so a missing session must not fall through to an empty id.
      const userId = req.session?.userId;
      if (!userId) {
        res.status(401).json({ error: 'unauthenticated' });
        return;
      }
      // The plaintext token appears exactly once, in this response.
      res.status(201).json(await deps.service.create(userId, parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      const params = TOKEN_PARAM.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      await deps.service.revoke(params.data.id, {
        userId: req.session?.userId ?? '',
        role: req.session?.role ?? 'user',
      });
      res.status(204).end();
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof ApiTokenError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}