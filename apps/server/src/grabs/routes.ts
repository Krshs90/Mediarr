import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { TV_GRAB_DTO, TV_GRAB_LIST_RESPONSE, TV_GRAB_REQUEST } from '@mediarr/shared';
import { DownloadClientError } from '../download-clients/service.js';
import type { DownloadGrabRowWithClient } from './store.js';
import { GrabError, type GrabService } from './service.js';

/**
 * TV grab API (#29): the manual half of the acquisition chain — grab a
 * release from the series' release search into a download client, and read
 * the series' grab history. Admin-only like the rest of the /tv mutation
 * surface (grabbing changes library state); the user-facing search stays
 * on the module router. Mounted at /api/v1/tv/grabs in app.ts.
 */

const LIST_QUERY = z.object({
  seriesId: z.string().uuid(),
});

/**
 * The wire mapping — the same boundary-validation posture as the
 * download-import surface: rows stay loose (the reason column is text),
 * the DTO schemas enforce the static vocabularies on the way out.
 */
function toDto(row: DownloadGrabRowWithClient) {
  return {
    id: row.id,
    // TV grabs always carry the series scope; the fallback only exists so
    // the row shape (nullable for future modules' scope columns) typechecks.
    seriesId: row.seriesId ?? '',
    title: row.title,
    downloadUrl: row.downloadUrl,
    guid: row.guid,
    size: row.size,
    seeders: row.seeders,
    category: row.category,
    clientId: row.clientId,
    clientName: row.clientName,
    torrentId: row.torrentId,
    status: row.status,
    reason: row.reason,
    rootFolderId: row.rootFolderId,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface TvGrabRouteDeps {
  service: GrabService;
}

export function tvGrabRoutes(deps: TvGrabRouteDeps): Router {
  const router = Router();

  // The series' grab history, newest first.
  router.get('/', async (req, res, next) => {
    try {
      const parsed = LIST_QUERY.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const grabs = await deps.service.listBySeries(parsed.data.seriesId);
      res.json(TV_GRAB_LIST_RESPONSE.parse({ grabs: grabs.map(toDto) }));
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const parsed = TV_GRAB_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.status(201).json(TV_GRAB_DTO.parse(toDto(await deps.service.grab(parsed.data))));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  // DownloadClientError rides along: add-torrent failures (an unreachable
  // client, a deleted row) answer with the download-client service's own
  // static codes.
  if (error instanceof GrabError || error instanceof DownloadClientError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}