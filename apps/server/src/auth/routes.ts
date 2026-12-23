import { Router, type NextFunction, type Response } from 'express';
import type { CookieOptions } from 'express';
import {
  CHANGE_PASSWORD_REQUEST,
  LOGIN_REQUEST,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
} from '@mediarr/shared';
import type { MediarrDb } from '@mediarr/db';
import type { ServerConfig } from '../config.js';
import type { Logger } from '../lib/logger.js';
import { loginIdentity, type LoginIdentity } from '../lib/login-throttle.js';
import { UserError, type UserService } from '../users/service.js';
import type { SessionStore } from './sessions.js';
import { destroySession } from './sessions.js';
import { loginUser } from './service.js';
import { requireAuth } from './middleware.js';

export interface AuthRouteDeps {
  db: MediarrDb;
  store: SessionStore;
  config: ServerConfig;
  logger: Logger;
  /** Called after a successful login; clears the throttling counters. */
  onLoginSuccess?: (identity: LoginIdentity) => Promise<void>;
  /** Change-own-password (issue #16); not admin-only, so it lives here. */
  users: Pick<UserService, 'changeOwnPassword'>;
}

function cookieOptions(config: ServerConfig): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.nodeEnv === 'production',
    maxAge: SESSION_TTL_SECONDS * 1000,
    path: '/',
  };
}

export function authRoutes(deps: AuthRouteDeps): Router {
  const router = Router();

  // Login attempts are throttled by the custom middleware mounted in app.ts
  // before this router; CodeQL's missing-rate-limiting query only recognizes
  // library limiters, so the handler is excluded via the codeql comment.
  // codeql[js/missing-rate-limiting]
  router.post('/login', async (req, res, next) => {
    try {
      // Login throttling is applied by the per-IP and per-username counters
      // mounted in app.ts before this router.
      const parsed = LOGIN_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const result = await loginUser(
        deps.db,
        deps.store,
        parsed.data.username,
        parsed.data.password,
      );
      if (!result) {
        // Failed-attempt log (issue #15): username and address only, never
        // the password.
        deps.logger.warn(
          { ip: req.ip ?? 'unknown', username: parsed.data.username },
          'Failed login attempt',
        );
        res.status(401).json({ error: 'invalid_credentials' });
        return;
      }
      // Built with the same normalizer the throttle middleware counts with,
      // so the clear always targets the keys the attempt incremented
      // (issue #290: the raw username left mixed-case counters uncleared).
      await deps.onLoginSuccess?.(loginIdentity(req));
      res.cookie(SESSION_COOKIE, result.token, cookieOptions(deps.config));
      res.json({ user: result.user });
    } catch (error) {
      next(error);
    }
  });

  router.post('/logout', async (req, res, next) => {
    try {
      // eslint-disable-next-line security/detect-object-injection -- key is the fixed SESSION_COOKIE constant
      const token = req.cookies?.[SESSION_COOKIE];
      if (typeof token === 'string' && token.length > 0) {
        await destroySession(deps.store, token);
      }
      res.clearCookie(SESSION_COOKIE, { path: '/' });
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  router.get('/me', requireAuth(deps.store), (req, res) => {
    const session = req.session;
    if (!session) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    res.json({
      user: {
        id: session.userId,
        username: session.username,
        role: session.role,
        createdAt: session.createdAt,
      },
    });
  });

  // Change own password (issue #16): verifies the current password, re-hashes
  // the new one, invalidates every other device and keeps this session.
  router.post('/password', requireAuth(deps.store), async (req, res, next) => {
    try {
      const parsed = CHANGE_PASSWORD_REQUEST.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const session = req.session;
      // eslint-disable-next-line security/detect-object-injection -- key is the fixed SESSION_COOKIE constant
      const token = req.cookies?.[SESSION_COOKIE];
      if (!session || typeof token !== 'string' || token.length === 0) {
        res.status(401).json({ error: 'unauthenticated' });
        return;
      }
      await deps.users.changeOwnPassword(session.userId, token, session, parsed.data);
      res.status(204).end();
    } catch (error) {
      respondError(res, next, error);
    }
  });

  return router;
}

function respondError(res: Response, next: NextFunction, error: unknown): void {
  if (error instanceof UserError) {
    res.status(error.status).json({ error: error.code });
    return;
  }
  next(error);
}