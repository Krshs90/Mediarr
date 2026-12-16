import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import {
  ERROR_RESPONSE,
  MUSIC_PROFILE_REQUEST,
  MUSIC_QUALITY_PROFILE_REQUEST,
} from '@mediarr/shared';
import {
  MusicQualityProfileError,
  type MusicQualityProfileService,
} from './service.js';

export interface MusicQualityProfileRouteDeps {
  service: MusicQualityProfileService;
}

/**
 * Music quality-profile management API (issue #41). Mounted behind
 * requireAuth + requireAdmin in app.ts, mirroring the movie profile routes
 * (#37). Name conflicts answer 409 with a static code; the request body
 * shape is validated against the shared schema before the service sees it.
 */
export function musicQualityProfileRoutes(deps: MusicQualityProfileRouteDeps): Router {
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
      const parsed = MUSIC_QUALITY_PROFILE_REQUEST.safeParse(req.body);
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
      const parsed = MUSIC_QUALITY_PROFILE_REQUEST.safeParse(req.body);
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

// Artist ids are uuids; validating before the service keeps a malformed
// param from reaching Postgres as an invalid-uuid query error — the same
// guard the movie assignment (#37) and tv-series routes (#123) pin.
const ARTIST_ID_SCHEMA = z.string().uuid();

/**
 * Artist→profile assignment (issue #41). Lives under /music alongside the
 * other music configuration routes; a null profileId resets the artist to
 * the seeded default profile. Lidarr assigns profiles per artist, so this
 * is the artist-level counterpart of the movie assignment (#37).
 */
export function musicProfileRoutes(deps: MusicQualityProfileRouteDeps): Router {
  const router = Router();

  router.put('/:artistId/quality-profile', async (req, res, next) => {
    if (!ARTIST_ID_SCHEMA.safeParse(req.params.artistId).success) {
      res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
      return;
    }
    try {
      const parsed = MUSIC_PROFILE_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
        return;
      }
      res.json(
        await deps.service.assignArtistProfile(req.params.artistId, parsed.data.profileId),
      );
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof MusicQualityProfileError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}