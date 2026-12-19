/**
 * Auth adapter for the MCP endpoint (issue #216): maps the session that
 * requireAuth resolved — cookie session or bearer API token — onto the SDK's
 * per-request AuthInfo, so tool handlers receive the caller's context through
 * extra.authInfo (the transport forwards it as MessageExtraInfo).
 *
 * The raw credential never leaves requireAuth: AuthInfo.token carries a
 * non-sensitive label saying which credential family authenticated the
 * request, and the data tools need (user id, username, role) rides in extra.
 */
import type { RequestHandler } from 'express';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { extractBearerToken } from '../auth/middleware.js';

declare module 'express-serve-static-core' {
  interface Request {
    /** Set by mcpAuthContext; the MCP SDK transport reads it per request. */
    auth?: AuthInfo;
  }
}

export function mcpAuthContext(): RequestHandler {
  return (req, res, next) => {
    const session = req.session;
    if (!session) {
      // requireAuth runs ahead of this middleware in app.ts; a request
      // arriving here without a session means that ordering broke — fail
      // closed with the same envelope the REST auth path uses.
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    const viaBearer = extractBearerToken(req.get('authorization')) !== null;
    req.auth = {
      token: viaBearer ? 'api-token' : 'session-cookie',
      clientId: 'mediarr',
      scopes: [],
      extra: {
        userId: session.userId,
        username: session.username,
        role: session.role,
      },
    };
    next();
  };
}
