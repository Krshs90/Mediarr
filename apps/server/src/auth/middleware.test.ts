import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { SESSION_COOKIE } from '@mediarr/shared';
import type { SessionData, SessionStore } from './sessions.js';
import {
  extractBearerToken,
  requireAdmin,
  requireAuth,
  type BearerSessionResolver,
} from './middleware.js';

function createFakeSessionStore(sessionJson?: string): SessionStore & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>();
  if (sessionJson !== undefined) {
    data.set('session:token-1', sessionJson);
  }
  return {
    data,
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
    },
    async del(key) {
      data.delete(key);
    },
  };
}

function callRequireAuth(
  store: SessionStore,
  cookie?: string,
  resolveBearer?: BearerSessionResolver,
  authorization?: string,
) {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  const req = {
    cookies: cookie === undefined ? undefined : { [SESSION_COOKIE]: cookie },
    get: (name: string) =>
      name.toLowerCase() === 'authorization' ? authorization : undefined,
  } as unknown as Request;
  const next = vi.fn();
  // The express RequestHandler type doesn't model the async return precisely;
  // requireAuth is an async handler in practice.
  const handler = requireAuth(store, resolveBearer) as unknown as (
    req: Request,
    res: Response,
    next: (err?: unknown) => void,
  ) => Promise<void>;
  return {
    next,
    req,
    result: handler(req, res as unknown as Response, next).then(() => ({ res, next })),
  };
}

function callRequireAdmin(session?: { role: 'admin' | 'user' }) {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  const next = vi.fn();
  requireAdmin({ session } as unknown as Request, res as unknown as Response, next);
  return { res, next };
}

describe('requireAdmin', () => {
  it('lets admins through', () => {
    const { res, next } = callRequireAdmin({ role: 'admin' });
    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(0);
  });

  it('rejects non-admin users with 403', () => {
    const { res, next } = callRequireAdmin({ role: 'user' });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: 'forbidden' });
  });

  it('rejects requests without a session with 403', () => {
    const { res, next } = callRequireAdmin(undefined);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: 'forbidden' });
  });
});

describe('requireAuth epoch check', () => {
  const sessionJson = JSON.stringify({
    userId: 'user-1',
    username: 'admin',
    role: 'admin',
    epoch: '0',
    createdAt: '2026-12-10T00:00:00Z',
  });

  it('lets a session with the current epoch through', async () => {
    const store = createFakeSessionStore(sessionJson);
    const { req, next, result } = callRequireAuth(store, 'token-1');
    const { res } = await result;
    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(0);
    expect(req.session).toMatchObject({ userId: 'user-1', role: 'admin' });
  });

  it('rejects a session stamped under a stale epoch with 401', async () => {
    const store = createFakeSessionStore(sessionJson);
    // A bump (password change, role change, delete) invalidates old sessions.
    store.data.set('auth-epoch:user-1', '999');
    const { next, result } = callRequireAuth(store, 'token-1');
    const { res } = await result;
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'unauthenticated' });
  });

  it('rejects requests without a session cookie with 401', async () => {
    const store = createFakeSessionStore();
    const { next, result } = callRequireAuth(store);
    const { res } = await result;
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });
});

describe('extractBearerToken (issue #215)', () => {
  it('extracts the credential from a well-formed header, scheme case-insensitive', () => {
    expect(extractBearerToken('Bearer mdr_abc')).toBe('mdr_abc');
    expect(extractBearerToken('bearer mdr_abc')).toBe('mdr_abc');
    expect(extractBearerToken('  BEARER   mdr_abc  ')).toBe('mdr_abc');
  });

  it('returns null for anything that is not a bearer credential', () => {
    expect(extractBearerToken(undefined)).toBeNull();
    expect(extractBearerToken('')).toBeNull();
    expect(extractBearerToken('Basic dXNlcjpwYXNz')).toBeNull();
    expect(extractBearerToken('Bearer')).toBeNull();
    expect(extractBearerToken('Bearer ')).toBeNull();
    // A credential is one token; extra words make the header malformed.
    expect(extractBearerToken('Bearer two tokens')).toBeNull();
  });
});

describe('requireAuth bearer fallback (issue #215)', () => {
  const tokenSession: SessionData = {
    userId: 'user-9',
    username: 'agent',
    role: 'user',
    epoch: '0',
    createdAt: '2026-12-18T00:00:00Z',
  };

  const cookieSessionJson = JSON.stringify({
    userId: 'user-1',
    username: 'admin',
    role: 'admin',
    epoch: '0',
    createdAt: '2026-12-10T00:00:00Z',
  });

  it('installs the session a resolver returns for a valid bearer token', async () => {
    const store = createFakeSessionStore();
    const resolve = vi.fn(async () => tokenSession);
    const { req, next, result } = callRequireAuth(store, undefined, resolve, 'Bearer mdr_secret');
    const { res } = await result;
    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(0);
    expect(resolve).toHaveBeenCalledWith('mdr_secret');
    expect(req.session).toEqual(tokenSession);
  });

  it('rejects an unknown or revoked token with 401', async () => {
    const store = createFakeSessionStore();
    const { next, result } = callRequireAuth(store, undefined, async () => null, 'Bearer mdr_gone');
    const { res } = await result;
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'unauthenticated' });
  });

  it('never calls the resolver for a malformed authorization header', async () => {
    const store = createFakeSessionStore();
    const resolve = vi.fn(async () => tokenSession);
    const { next, result } = callRequireAuth(store, undefined, resolve, 'Basic dXNlcjpwYXNz');
    const { res } = await result;
    expect(resolve).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it('prefers a valid cookie session and skips the resolver', async () => {
    const store = createFakeSessionStore(cookieSessionJson);
    const resolve = vi.fn(async () => tokenSession);
    const { req, next, result } = callRequireAuth(store, 'token-1', resolve, 'Bearer mdr_secret');
    await result;
    expect(next).toHaveBeenCalledOnce();
    expect(resolve).not.toHaveBeenCalled();
    expect(req.session).toMatchObject({ userId: 'user-1' });
  });

  it('falls back to bearer when the cookie session is stale', async () => {
    const store = createFakeSessionStore(cookieSessionJson);
    // The epoch bump invalidated the cookie session; the bearer token is an
    // independent credential and still passes.
    store.data.set('auth-epoch:user-1', '999');
    const { req, next, result } = callRequireAuth(
      store,
      'token-1',
      async () => tokenSession,
      'Bearer mdr_secret',
    );
    await result;
    expect(next).toHaveBeenCalledOnce();
    expect(req.session).toEqual(tokenSession);
  });
});

describe('requireAuth empty-cookie handling', () => {
  const tokenSession: SessionData = {
    userId: 'user-9',
    username: 'agent',
    role: 'user',
    epoch: '0',
    createdAt: '2026-12-18T00:00:00Z',
  };

  // The cookie path carries no request-shape presence check: an empty
  // cookie value goes through readSession like any other token and maps to
  // no session (the bare `session:` key can never exist), so the outcome
  // must be identical to sending no cookie at all.
  it('answers 401 for an empty cookie value without a bearer resolver', async () => {
    const store = createFakeSessionStore();
    const { next, result } = callRequireAuth(store, '');
    const { res } = await result;
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'unauthenticated' });
  });

  it('falls back to bearer when the cookie value is an empty string', async () => {
    const store = createFakeSessionStore();
    const { req, next, result } = callRequireAuth(
      store,
      '',
      async () => tokenSession,
      'Bearer mdr_secret',
    );
    await result;
    expect(next).toHaveBeenCalledOnce();
    expect(req.session).toEqual(tokenSession);
  });
});