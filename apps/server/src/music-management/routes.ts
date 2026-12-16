import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { MUSIC_MONITORED_REQUEST } from '@mediarr/shared';
import { MusicManagementError, type MusicManagementService } from './service.js';

export interface MusicManagementRouteDeps {
  service: MusicManagementService;
}

// Artist/album ids are uuids; validating before the store keeps a malformed
// param from reaching Postgres as an invalid-uuid query error — the same
// guard the movie-management routes (#38) pin.
const MUSIC_ID_SCHEMA = z.string().uuid();

/**
 * Music-library management (issue #42): the artist and album monitored
 * toggles. Mounted behind requireAuth + requireAdmin in app.ts under
 * /api/v1/music, next to the other music config routes; the user-scoped
 * reads live on the module router (GET /api/v1/modules/music/library).
 * Music has no manual-identify flow — MBID matching happens during
 * library import (#160) — so the toggle is the whole surface.
 */
export function musicManagementRoutes(deps: MusicManagementRouteDeps): Router {
  const router = Router();

  router.put('/artists/:artistId/monitored', async (req, res, next) => {
    try {
      if (!MUSIC_ID_SCHEMA.safeParse(req.params.artistId).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const parsed = MUSIC_MONITORED_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(
        await deps.service.setArtistMonitored(req.params.artistId, parsed.data.monitored),
      );
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.put('/albums/:albumId/monitored', async (req, res, next) => {
    try {
      if (!MUSIC_ID_SCHEMA.safeParse(req.params.albumId).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const parsed = MUSIC_MONITORED_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.service.setAlbumMonitored(req.params.albumId, parsed.data.monitored));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof MusicManagementError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}