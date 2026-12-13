import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { SERIES_MONITORED_REQUEST, SERIES_TMDB_ID_REQUEST } from '@mediarr/shared';
import { TvSeriesError, type TvSeriesService } from './service.js';

export interface TvSeriesRouteDeps {
  service: TvSeriesService;
}

// Series ids are uuids; validating before the store keeps a malformed param
// from reaching Postgres as an invalid-uuid query error.
const SERIES_ID_SCHEMA = z.string().uuid();

/**
 * Series-library management (issue #123): the monitored toggle and the
 * manual identify flow. Mounted behind requireAuth + requireAdmin in app.ts,
 * next to the other /tv configuration routes; the user-scoped reads live on
 * the module router (GET /api/v1/modules/tv/series).
 */
export function tvSeriesRoutes(deps: TvSeriesRouteDeps): Router {
  const router = Router();

  router.put('/series/:seriesId/monitored', async (req, res, next) => {
    try {
      if (!SERIES_ID_SCHEMA.safeParse(req.params.seriesId).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const parsed = SERIES_MONITORED_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(
        await deps.service.setSeriesMonitored(req.params.seriesId, parsed.data.monitored),
      );
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.put('/series/:seriesId/tmdb-id', async (req, res, next) => {
    try {
      if (!SERIES_ID_SCHEMA.safeParse(req.params.seriesId).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const parsed = SERIES_TMDB_ID_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(
        await deps.service.identifySeriesTmdbId(
          req.params.seriesId,
          parsed.data.tmdbId,
          parsed.data.replace,
        ),
      );
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof TvSeriesError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}