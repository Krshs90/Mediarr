import type { RequestHandler } from 'express';
import { SESSION_COOKIE } from '@mediarr/shared';
import type { SessionStore, SessionData } from './sessions.js';
import { readAuthEpoch, readSession } from './sessions.js';

declare module 'express-serve-static-core' {
  interface Request {
    session?: SessionData;
  }
}

/**
 * Maps a plaintext API token (issue #215) to the session to install. Wired
 * in app.ts to the API token service; returns null for unknown or revoked
 * tokens. Absent from the middleware when no bearer support is wired, in
 * which case cookie sessions are the only credential.
 */
export type BearerSessionResolver = (plaintext: string) => Promise<SessionData | null>;

/**
 * Extracts the bearer token from an Authorization header. RFC 7235 makes
 * the scheme case-insensitive; anything that is not a well-formed
 * `Bearer <credential>` yields null.
 */
export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (typeof authorizationHeader !== 'string') {
    return null;
  }
  const match = /^bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

export const requireAuth: (
  store: SessionStore,
  resolveBearer?: BearerSessionResolver,
) => RequestHandler =
  (store, resolveBearer) =>
  async (req, res, next) => {
    // eslint-disable-next-line security/detect-object-injection -- key is the fixed SESSION_COOKIE constant
    const cookieToken = req.cookies?.[SESSION_COOKIE];
    if (typeof cookieToken === 'string' && cookieToken.length > 0) {
      const session = await readSession(store, cookieToken);
      if (session) {
        // Sessions minted before an epoch bump (password change, role change,
        // user delete) are stale and must not pass (issue #16).
        const currentEpoch = await readAuthEpoch(store, session.userId);
        if (session.epoch === currentEpoch) {
          req.session = session;
          next();
          return;
        }
      }
    }
    // Bearer fallback (issue #215): API tokens and MCP agents authenticate
    // with `Authorization: Bearer` instead of the session cookie. The
    // resolver synthesizes the session from the live user row — the role is
    // always current and the epoch is read fresh per request, so tokens
    // survive epoch bumps by design (only revocation or user deletion ends
    // them). A stale or missing cookie simply falls through to this path.
    if (resolveBearer) {
      const bearerToken = extractBearerToken(req.get('authorization'));
      if (bearerToken !== null) {
        const session = await resolveBearer(bearerToken);
        if (session) {
          req.session = session;
          next();
          return;
        }
      }
    }
    res.status(401).json({ error: 'unauthenticated' });
  };

/**
 * Admin-only gate. Must run after requireAuth so req.session is populated.
 */
export const requireAdmin: RequestHandler = (req, res, next) => {
  if (req.session?.role !== 'admin') {
    res.status(403).json({ error: 'forbidden' });
    return;
  }
  next();
};