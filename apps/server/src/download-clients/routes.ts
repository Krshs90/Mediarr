import { Router, type NextFunction, type Response } from 'express';
import {
  DOWNLOAD_ACQUISITION_DEFAULTS_REQUEST,
  DOWNLOAD_CLIENT_REQUEST,
  TORRENT_ADD_REQUEST,
} from '@mediarr/shared';
import { DownloadClientError, type DownloadClientService } from './service.js';

export interface DownloadClientRouteDeps {
  service: DownloadClientService;
}

/**
 * Download-client management API (issue #30). Mounted behind requireAuth +
 * requireAdmin in app.ts, so every route here is admin-only. Credentials
 * never appear in responses; test outcomes are returned as 200 results with
 * static reason codes, not as HTTP errors. Torrent routes address torrents
 * by info hash under their client.
 */
export function downloadClientRoutes(deps: DownloadClientRouteDeps): Router {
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
      const parsed = DOWNLOAD_CLIENT_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.status(201).json(await deps.service.create(parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  // Test a configuration without saving it.
  router.post('/test', async (req, res, next) => {
    try {
      const parsed = DOWNLOAD_CLIENT_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.service.testRequest(parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  // Acquisition defaults (#33): per-module default client + category.
  // Registered before '/:id' — PUT /defaults must not be captured by the
  // client-update route below.
  router.get('/defaults', async (_req, res, next) => {
    try {
      res.json(await deps.service.getDefaults());
    } catch (error) {
      next(error);
    }
  });

  router.put('/defaults', async (req, res, next) => {
    try {
      const parsed = DOWNLOAD_ACQUISITION_DEFAULTS_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.json(await deps.service.updateDefaults(parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.put('/:id', async (req, res, next) => {
    try {
      const parsed = DOWNLOAD_CLIENT_REQUEST.safeParse(req.body);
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

  router.post('/:id/test', async (req, res, next) => {
    try {
      res.json(await deps.service.test(req.params.id));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  // Torrent monitoring and control (issue #30): live reads from the client
  // and add/pause/resume/remove by info hash.
  router.get('/:id/torrents', async (req, res, next) => {
    try {
      res.json(await deps.service.listTorrents(req.params.id));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.post('/:id/torrents', async (req, res, next) => {
    try {
      const parsed = TORRENT_ADD_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.status(201).json(await deps.service.addTorrent(req.params.id, parsed.data));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.post('/:id/torrents/:torrentId/pause', async (req, res, next) => {
    try {
      await deps.service.pauseTorrent(req.params.id, req.params.torrentId);
      res.status(204).end();
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.post('/:id/torrents/:torrentId/resume', async (req, res, next) => {
    try {
      await deps.service.resumeTorrent(req.params.id, req.params.torrentId);
      res.status(204).end();
    } catch (error) {
      respondError(res, next, error);
    }
  });

  router.delete('/:id/torrents/:torrentId', async (req, res, next) => {
    try {
      await deps.service.removeTorrent(req.params.id, req.params.torrentId);
      res.status(204).end();
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof DownloadClientError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}