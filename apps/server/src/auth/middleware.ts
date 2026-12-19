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

/**
 * Resolves the session a request presents, from its credentials: the
 * session cookie first, then a bearer API token (issue #215). Returns null
 * when neither credential yields a live session.
 *
 * There is deliberately no request-shape presence check on the cookie:
 * readSession maps a missing or empty cookie value to no session (session
 * keys always carry a random token suffix, so the bare `session:` key can
 * never match), and the store lookups plus the epoch equality decide —
 * not the shape of the request. CodeQL's user-controlled-bypass query
 * flags a presence check guarding the epoch read below; removing it keeps
 * every observable outcome identical.
 *
 * The epoch check rejects sessions minted before an epoch bump (password
 * change, role change, user delete) — those must not pass (issue #16).
 */
async function resolveRequestSession(
  store: SessionStore,
  cookieToken: string | undefined,
  authorizationHeader: string | undefined,
  resolveBearer?: BearerSessionResolver,
): Promise<SessionData | null> {
  const cookieSession = await readSession(store, cookieToken ?? '');
  if (cookieSession) {
    const currentEpoch = await readAuthEpoch(store, cookieSession.userId);
    if (cookieSession.epoch === currentEpoch) {
      return cookieSession;
    }
  }
  // Bearer fallback (issue #215): API tokens and MCP agents authenticate
  // with `Authorization: Bearer` instead of the session cookie. The
  // resolver synthesizes the session from the live user row — the role is
  // always current and the epoch is read fresh per request, so tokens
  // survive epoch bumps by design (only revocation or user deletion ends
  // them). A stale or missing cookie simply falls through to this path.
  if (resolveBearer) {
    const bearerToken = extractBearerToken(authorizationHeader);
    if (bearerToken !== null) {
      const bearerSession = await resolveBearer(bearerToken);
      if (bearerSession) {
        return bearerSession;
      }
    }
  }
  return null;
}

export const requireAuth: (
  store: SessionStore,
  resolveBearer?: BearerSessionResolver,
) => RequestHandler =
  (store, resolveBearer) =>
  async (req, res, next) => {
    // eslint-disable-next-line security/detect-object-injection -- key is the fixed SESSION_COOKIE constant
    const cookieToken = req.cookies?.[SESSION_COOKIE];
    const session = await resolveRequestSession(
      store,
      cookieToken,
      req.get('authorization'),
      resolveBearer,
    );
    if (session === null) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    req.session = session;
    next();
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