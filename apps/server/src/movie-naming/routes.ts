import { Router, type NextFunction, type Response } from 'express';
import {
  MOVIE_NAMING_PREVIEW_REQUEST,
  MOVIE_NAMING_REQUEST,
} from '@mediarr/shared';
import { MovieNamingError, type MovieNamingService } from './service.js';

export interface MovieNamingRouteDeps {
  service: MovieNamingService;
}

/**
 * Movie-naming config + preview API (issue #37). Mounted behind
 * requireAuth + requireAdmin in app.ts under /movies/naming: settings-level
 * movie configuration, and the preview reflects the stored format — so both
 * are admin-only, like the rest of the /movies config surface. No disk
 * writes anywhere; renaming executes in M10.
 */
export function movieNamingRoutes(deps: MovieNamingRouteDeps): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      res.json(await deps.service.getFormat());
    } catch (error) {
      next(error);
    }
  });

  router.put('/', async (req, res, next) => {
    try {
      const parsed = MOVIE_NAMING_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.service.setFormat(parsed.data.format));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.post('/preview', async (req, res, next) => {
    try {
      const parsed = MOVIE_NAMING_PREVIEW_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.service.preview(parsed.data.movieId, parsed.data.format));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof MovieNamingError) {
    res.status(error.status).json({
      error: error.code,
      ...(error.reason !== undefined ? { reason: error.reason } : {}),
      ...(error.unknownPlaceholders !== undefined
        ? { unknown: error.unknownPlaceholders }
        : {}),
    });
    return;
  }
  next(error);
}