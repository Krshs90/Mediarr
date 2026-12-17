import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import {
  BOOK_PROFILE_REQUEST,
  BOOK_QUALITY_PROFILE_REQUEST,
  ERROR_RESPONSE,
} from '@mediarr/shared';
import {
  BookQualityProfileError,
  type BookQualityProfileService,
} from './service.js';

export interface BookQualityProfileRouteDeps {
  service: BookQualityProfileService;
}

/**
 * Book quality-profile management API (issue #45). Mounted behind
 * requireAuth + requireAdmin in app.ts, mirroring the music profile routes
 * (#41). Name conflicts answer 409 with a static code; the request body
 * shape is validated against the shared schema before the service sees it.
 */
export function bookQualityProfileRoutes(deps: BookQualityProfileRouteDeps): Router {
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
      const parsed = BOOK_QUALITY_PROFILE_REQUEST.safeParse(req.body);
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
      const parsed = BOOK_QUALITY_PROFILE_REQUEST.safeParse(req.body);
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

// Author ids are uuids; validating before the service keeps a malformed
// param from reaching Postgres as an invalid-uuid query error — the same
// guard the music assignment (#41) and tv-series routes (#123) pin.
const AUTHOR_ID_SCHEMA = z.string().uuid();

/**
 * Author→profile assignment (issue #45). Lives under /books alongside the
 * other books configuration routes; a null profileId resets the author to
 * the seeded default profile. Readarr assigns profiles per author, so this
 * is the author-level counterpart of the music assignment (#41).
 */
export function bookProfileRoutes(deps: BookQualityProfileRouteDeps): Router {
  const router = Router();

  // Admin-only config write — requireAuth + requireAdmin mount in app.ts,
  // which this file's analysis cannot see, and the guards the query reads
  // as authorization are just uuid/body shape validation. Nothing here is
  // brute-forceable: login is the app's only credential-facing surface and
  // it is throttled (app.ts). The handler is excluded via the codeql
  // comment, mirroring the login exclusions.
  // codeql[js/missing-rate-limiting]
  router.put('/:authorId/quality-profile', async (req, res, next) => {
    if (!AUTHOR_ID_SCHEMA.safeParse(req.params.authorId).success) {
      res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
      return;
    }
    try {
      const parsed = BOOK_PROFILE_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
        return;
      }
      res.json(
        await deps.service.assignAuthorProfile(req.params.authorId, parsed.data.profileId),
      );
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof BookQualityProfileError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}
