import { Router } from 'express';
import { z } from 'zod';
import {
  ERROR_RESPONSE,
  MOVIE_COLLECTION_MONITORED_REQUEST,
  MOVIE_COLLECTION_SUMMARY_DTO,
} from '@mediarr/shared';
import type { MovieCollectionAdminStore } from './store.js';

export interface MoviesCollectionRouteDeps {
  store: MovieCollectionAdminStore;
}

// Collection ids are uuids; validating before the store keeps a malformed
// param from reaching Postgres as an invalid-uuid query error — the same
// guard the tv-series routes (#123) pin.
const COLLECTION_ID_SCHEMA = z.string().uuid();

/**
 * Collection management (issue #36): the monitored toggle. Mounted behind
 * requireAuth + requireAdmin in app.ts, next to the movie import trigger;
 * the user-scoped reads live on the module router
 * (GET /api/v1/modules/movies/collections).
 */
export function moviesCollectionRoutes(deps: MoviesCollectionRouteDeps): Router {
  const router = Router();

  router.put('/collections/:collectionId/monitored', async (req, res) => {
    if (!COLLECTION_ID_SCHEMA.safeParse(req.params.collectionId).success) {
      res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
      return;
    }
    const parsed = MOVIE_COLLECTION_MONITORED_REQUEST.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_request' }));
      return;
    }
    const row = await deps.store.setMonitored(req.params.collectionId, parsed.data.monitored);
    if (row === null) {
      res.status(404).json(ERROR_RESPONSE.parse({ error: 'not_found' }));
      return;
    }
    res.json(MOVIE_COLLECTION_SUMMARY_DTO.parse(row));
  });

  return router;
}