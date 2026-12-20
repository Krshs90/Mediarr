import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import {
  BOOK_GRAB_DTO,
  BOOK_GRAB_LIST_RESPONSE,
  BOOK_GRAB_REQUEST,
  MOVIE_GRAB_DTO,
  MOVIE_GRAB_LIST_RESPONSE,
  MOVIE_GRAB_REQUEST,
  MUSIC_GRAB_DTO,
  MUSIC_GRAB_LIST_RESPONSE,
  MUSIC_GRAB_REQUEST,
  TV_GRAB_DTO,
  TV_GRAB_LIST_RESPONSE,
  TV_GRAB_REQUEST,
} from '@mediarr/shared';
import { DownloadClientError } from '../download-clients/service.js';
import type { DownloadGrabRowWithClient } from './store.js';
import { GrabError, type GrabService } from './service.js';

/**
 * The grab API (#29 TV, #145 movies, #161 music, #176 books): the manual
 * half of the acquisition chain — grab a release from the module's release
 * search into a download client, and read the module's grab history.
 * Admin-only like the rest of the mutation surface (grabbing changes
 * library state); the user-facing search stays on the module router.
 * Mounted at /api/v1/tv/grabs, /api/v1/movies/grabs, /api/v1/music/grabs
 * and /api/v1/books/grabs in app.ts — one service, module-explicit routes.
 */

const TV_LIST_QUERY = z.object({
  seriesId: z.string().uuid(),
});

const MOVIE_LIST_QUERY = z.object({
  movieId: z.string().uuid(),
});

const MUSIC_LIST_QUERY = z.object({
  albumId: z.string().uuid(),
});

const BOOK_LIST_QUERY = z.object({
  bookId: z.string().uuid(),
});

/**
 * The wire mapping — the same boundary-validation posture as the
 * download-import surface: rows stay loose (the reason column is text),
 * the DTO schemas enforce the static vocabularies on the way out. The
 * shared fields map once; each module's mapper adds its scope id.
 */
function grabDtoBase(row: DownloadGrabRowWithClient) {
  return {
    id: row.id,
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

function toDto(row: DownloadGrabRowWithClient) {
  return {
    // TV grabs always carry the series scope; the fallback only exists so
    // the row shape (nullable for other modules' scope columns) typechecks.
    seriesId: row.seriesId ?? '',
    ...grabDtoBase(row),
  };
}

function toMovieDto(row: DownloadGrabRowWithClient) {
  return {
    // Movie grabs always carry the movie scope (#145); same fallback note.
    movieId: row.movieId ?? '',
    ...grabDtoBase(row),
  };
}

function toMusicDto(row: DownloadGrabRowWithClient) {
  return {
    // Music grabs always carry the album scope (#161); same fallback note.
    albumId: row.albumId ?? '',
    ...grabDtoBase(row),
  };
}

function toBookDto(row: DownloadGrabRowWithClient) {
  return {
    // Book grabs always carry the book scope (#176); same fallback note.
    bookId: row.bookId ?? '',
    ...grabDtoBase(row),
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
      const parsed = TV_LIST_QUERY.safeParse(req.query);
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

export interface MovieGrabRouteDeps {
  service: GrabService;
}

/**
 * The movie grab API (#145): the movie-side mirror of tvGrabRoutes — same
 * static codes, same admin gating (the mount's concern), same wire
 * boundary, module-explicit scope id.
 */
export function movieGrabRoutes(deps: MovieGrabRouteDeps): Router {
  const router = Router();

  // The movie's grab history, newest first.
  router.get('/', async (req, res, next) => {
    try {
      const parsed = MOVIE_LIST_QUERY.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const grabs = await deps.service.listByMovie(parsed.data.movieId);
      res.json(MOVIE_GRAB_LIST_RESPONSE.parse({ grabs: grabs.map(toMovieDto) }));
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const parsed = MOVIE_GRAB_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.status(201).json(MOVIE_GRAB_DTO.parse(toMovieDto(await deps.service.grab(parsed.data))));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

export interface MusicGrabRouteDeps {
  service: GrabService;
}

/**
 * The music grab API (#161): the music-side mirror of movieGrabRoutes —
 * same static codes, same admin gating (the mount's concern), same wire
 * boundary, module-explicit scope id.
 */
export function musicGrabRoutes(deps: MusicGrabRouteDeps): Router {
  const router = Router();

  // The album's grab history, newest first.
  router.get('/', async (req, res, next) => {
    try {
      const parsed = MUSIC_LIST_QUERY.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const grabs = await deps.service.listByAlbum(parsed.data.albumId);
      res.json(MUSIC_GRAB_LIST_RESPONSE.parse({ grabs: grabs.map(toMusicDto) }));
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const parsed = MUSIC_GRAB_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.status(201).json(MUSIC_GRAB_DTO.parse(toMusicDto(await deps.service.grab(parsed.data))));
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

export interface BookGrabRouteDeps {
  service: GrabService;
}

/**
 * The book grab API (#176): the books-side mirror of musicGrabRoutes —
 * same static codes, same admin gating (the mount's concern), same wire
 * boundary, module-explicit scope id.
 */
export function bookGrabRoutes(deps: BookGrabRouteDeps): Router {
  const router = Router();

  // The book's grab history, newest first.
  router.get('/', async (req, res, next) => {
    try {
      const parsed = BOOK_LIST_QUERY.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const grabs = await deps.service.listByBook(parsed.data.bookId);
      res.json(BOOK_GRAB_LIST_RESPONSE.parse({ grabs: grabs.map(toBookDto) }));
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const parsed = BOOK_GRAB_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      res.status(201).json(BOOK_GRAB_DTO.parse(toBookDto(await deps.service.grab(parsed.data))));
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