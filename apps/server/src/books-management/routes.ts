import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { BOOK_MONITORED_REQUEST } from '@mediarr/shared';
import { BookManagementError, type BookManagementService } from './service.js';

export interface BookManagementRouteDeps {
  service: BookManagementService;
}

// Author/book ids are uuids; validating before the store keeps a malformed
// param from reaching Postgres as an invalid-uuid query error — the same
// guard the music-management routes (#42) pin.
const BOOK_ID_SCHEMA = z.string().uuid();

/**
 * Books-library management (issue #46): the author and book monitored
 * toggles. Mounted behind requireAuth + requireAdmin in app.ts under
 * /api/v1/books, next to the other books config routes; the user-scoped
 * reads live on the module router (GET /api/v1/modules/books/library).
 * Books have no manual-identify flow — OpenLibrary matching happens during
 * library import (#175) — so the toggle is the whole surface.
 */
export function bookManagementRoutes(deps: BookManagementRouteDeps): Router {
  const router = Router();

  router.put('/authors/:authorId/monitored', async (req, res, next) => {
    try {
      if (!BOOK_ID_SCHEMA.safeParse(req.params.authorId).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const parsed = BOOK_MONITORED_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(
        await deps.service.setAuthorMonitored(req.params.authorId, parsed.data.monitored),
      );
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.put('/books/:bookId/monitored', async (req, res, next) => {
    try {
      if (!BOOK_ID_SCHEMA.safeParse(req.params.bookId).success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const parsed = BOOK_MONITORED_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.service.setBookMonitored(req.params.bookId, parsed.data.monitored));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof BookManagementError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}