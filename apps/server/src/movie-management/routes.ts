import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { MOVIE_MONITORED_REQUEST, MOVIE_TMDB_ID_REQUEST } from '@mediarr/shared';
import { MovieManagementError, type MovieManagementService } from './service.js';

export interface MovieManagementRouteDeps {
  service: MovieManagementService;
}

// Movie ids are uuids; validating before the store keeps a malformed param
// from reaching Postgres as an invalid-uuid query error — the same guard
// the tv-series routes (#123) pin.
const MOVIE_ID_SCHEMA = z.string().uuid();

/**
 * Movie-library management (issue #38): the monitored toggle and the manual
 * identify flow. Mounted behind requireAuth + requireAdmin in app.ts under
 * /api/v1/movies, next to the other movie config routes; the user-scoped
 * reads live on the module router (GET /api/v1/modules/movies/library).
 */
export function movieManagementRoutes(deps: MovieManagementRouteDeps): Router {
  const router = Router();

  router.put('/:movieId/monitored', async (req, res, next) => {
    try {
      if (!MOVIE_ID_SCHEMA.safeParse(req.params.movieId).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const parsed = MOVIE_MONITORED_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(
        await deps.service.setMovieMonitored(req.params.movieId, parsed.data.monitored),
      );
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.put('/:movieId/tmdb-id', async (req, res, next) => {
    try {
      if (!MOVIE_ID_SCHEMA.safeParse(req.params.movieId).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const parsed = MOVIE_TMDB_ID_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.service.identifyMovieTmdbId(req.params.movieId, parsed.data.tmdbId));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof MovieManagementError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}