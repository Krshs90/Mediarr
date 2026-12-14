import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import {
  ERROR_RESPONSE,
  MOVIE_PROFILE_REQUEST,
  QUALITY_PROFILE_REQUEST,
} from '@mediarr/shared';
import {
  MovieQualityProfileError,
  type MovieQualityProfileService,
} from './service.js';

export interface MovieQualityProfileRouteDeps {
  service: MovieQualityProfileService;
}

/**
 * Movie quality-profile management API (issue #37). Mounted behind
 * requireAuth + requireAdmin in app.ts, mirroring the TV profile routes
 * (#109). Name conflicts answer 409 with a static code; the request body
 * shape is validated against the shared schema before the service sees it.
 */
export function movieQualityProfileRoutes(deps: MovieQualityProfileRouteDeps): Router {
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
      const parsed = QUALITY_PROFILE_REQUEST.safeParse(req.body);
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
      const parsed = QUALITY_PROFILE_REQUEST.safeParse(req.body);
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

// Movie ids are uuids; validating before the service keeps a malformed
// param from reaching Postgres as an invalid-uuid query error — the same
// guard the movie collection toggle (#36) and tv-series routes (#123) pin.
const MOVIE_ID_SCHEMA = z.string().uuid();

/**
 * Movie→profile assignment (issue #37). Lives under /movies alongside the
 * other movie configuration routes; a null profileId resets the movie to
 * the seeded default profile.
 */
export function movieProfileRoutes(deps: MovieQualityProfileRouteDeps): Router {
  const router = Router();

  router.put('/:movieId/quality-profile', async (req, res, next) => {
    if (!MOVIE_ID_SCHEMA.safeParse(req.params.movieId).success) {
      res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
      return;
    }
    try {
      const parsed = MOVIE_PROFILE_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
        return;
      }
      res.json(
        await deps.service.assignMovieProfile(req.params.movieId, parsed.data.profileId),
      );
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof MovieQualityProfileError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}