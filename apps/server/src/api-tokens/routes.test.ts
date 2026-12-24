/**
 * Route-level tests for API token management (issue #215). The real
 * requireAuth chain runs — cookie sessions for the acting user, plus a
 * bearer round-trip through the token service — on bare express apps with
 * in-memory stores (no Postgres, no Redis), mirroring users/routes.test.ts.
 */
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import { afterAll, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '@mediarr/shared';
import { requireAuth } from '../auth/middleware.js';
import { createSession, type SessionStore } from '../auth/sessions.js';
import type { UserRow } from '../users/store.js';
import { createApiTokenService } from './service.js';
import { apiTokenRoutes } from './routes.js';
import type { ApiTokenRow, ApiTokenStore } from './store.js';

const servers: Server[] = [];

const ADMIN_ID = randomUUID();
const USER_ID = randomUUID();
const OTHER_ID = randomUUID();

function userRows(): UserRow[] {
  return [
    {
      id: ADMIN_ID,
      username: 'admin',
      passwordHash: '$2b$10$notusedbytheseroutes',
      role: 'admin',
      createdAt: new Date('2026-12-18T00:00:00Z'),
    },
    {
      id: USER_ID,
      username: 'member',
      passwordHash: '$2b$10$notusedbytheseroutes',
      role: 'user',
      createdAt: new Date('2026-12-18T00:00:00Z'),
    },
    {
      id: OTHER_ID,
      username: 'other',
      passwordHash: '$2b$10$notusedbytheseroutes',
      role: 'user',
      createdAt: new Date('2026-12-18T00:00:00Z'),
    },
  ];
}

function tokenRow(userId: string, overrides: Partial<ApiTokenRow> = {}): ApiTokenRow {
  return {
    id: randomUUID(),
    userId,
    name: 'seeded',
    // A fixed digest stand-in: seeded rows are never resolved by plaintext.
    tokenHash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
    tokenPrefix: 'mdr_seede0',
    lastUsedAt: null,
    createdAt: new Date('2026-12-18T00:00:00Z'),
    ...overrides,
  };
}

/** In-memory ApiTokenStore — the store.ts surface without Postgres. */
function fakeTokenStore(rows: ApiTokenRow[] = []): ApiTokenStore & { rows: ApiTokenRow[] } {
  const state = rows.map((row) => ({ ...row }));
  return {
    rows: state,
    async insert(inserted) {
      const created: ApiTokenRow = {
        ...inserted,
        id: randomUUID(),
        lastUsedAt: null,
        createdAt: new Date(),
      };
      state.push(created);
      return { ...created };
    },
    async listByUser(userId) {
      return state
        .filter((row) => row.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((row) => ({ ...row }));
    },
    async listAll() {
      return [...state]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((row) => ({ ...row }));
    },
    async countByUser(userId) {
      return state.filter((row) => row.userId === userId).length;
    },
    async getById(id) {
      return state.find((row) => row.id === id) ?? null;
    },
    async getByHash(tokenHash) {
      return state.find((row) => row.tokenHash === tokenHash) ?? null;
    },
    async setLastUsedAt(id, at) {
      const target = state.find((row) => row.id === id);
      if (target) {
        target.lastUsedAt = at;
      }
    },
    async remove(id) {
      const index = state.findIndex((row) => row.id === id);
      if (index === -1) {
        return false;
      }
      state.splice(index, 1);
      return true;
    },
  };
}

function fakeUserStore(rows: UserRow[]) {
  return {
    async getById(id: string) {
      return rows.find((row) => row.id === id) ?? null;
    },
  };
}

function fakeSessionStore(): SessionStore {
  const data = new Map<string, string>();
  return {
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

async function mount(options: {
  tokens?: ApiTokenRow[];
  acting: { userId: string; username: string; role: 'admin' | 'user' };
}): Promise<{
  url: string;
  cookie: string;
  tokenStore: ApiTokenStore & { rows: ApiTokenRow[] };
}> {
  const tokenStore = fakeTokenStore(options.tokens ?? []);
  const sessionStore = fakeSessionStore();
  const service = createApiTokenService({
    tokenStore,
    userStore: fakeUserStore(userRows()),
    sessionStore,
  });
  // The acting user signs in normally, so routes run behind the real
  // cookie → session → epoch chain; the bearer resolver is wired exactly
  // like app.ts does it.
  const { token } = await createSession(sessionStore, {
    userId: options.acting.userId,
    username: options.acting.username,
    role: options.acting.role,
    epoch: '0',
  });
  const app = express();
  // Mirrors app.ts: JSON bodies parsed before the routers run.
  app.use(express.json());
  app.use(cookieParser());
  app.use(
    '/api/v1/auth/tokens',
    requireAuth(sessionStore, service.resolveSession),
    apiTokenRoutes({ service }),
  );
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return {
    url: `http://127.0.0.1:${port}/api/v1/auth/tokens`,
    cookie: `${SESSION_COOKIE}=${token}`,
    tokenStore,
  };
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

const MEMBER = { userId: USER_ID, username: 'member', role: 'user' as const };
const ADMIN = { userId: ADMIN_ID, username: 'admin', role: 'admin' as const };

describe('api token routes (issue #215)', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const { url } = await mount({ acting: MEMBER });
    const get = await fetch(url);
    expect(get.status).toBe(401);
    await expect(get.json()).resolves.toEqual({ error: 'unauthenticated' });
    const post = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'no-session' }),
    });
    expect(post.status).toBe(401);
  });

  it('creates a token whose plaintext appears exactly once', async () => {
    const { url, cookie, tokenStore } = await mount({ acting: MEMBER });

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: '  claude-agent  ' }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      token: { id: string; name: string; tokenPrefix: string };
      plaintext: string;
    };
    // The request schema trims the label.
    expect(body.token.name).toBe('claude-agent');
    expect(body.plaintext).toMatch(/^mdr_[A-Za-z0-9_-]{43}$/);
    expect(body.token.tokenPrefix).toBe(body.plaintext.slice(0, 8));
    // Neither the hash nor the plaintext rides along on the DTO.
    expect(JSON.stringify(body.token)).not.toContain(body.plaintext);
    expect(body.token).not.toHaveProperty('tokenHash');
    const stored = tokenStore.rows[0];
    expect(stored?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored?.tokenHash).not.toContain(body.plaintext);
  });

  it('rejects invalid names with 400 invalid_request', async () => {
    const { url, cookie } = await mount({ acting: MEMBER });
    for (const body of [{}, { name: '' }, { name: '   ' }, { name: 'x'.repeat(101) }]) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
  });

  it('answers 409 token_limit_reached at the per-user cap', async () => {
    const capped = Array.from({ length: 25 }, () => tokenRow(USER_ID));
    const { url, cookie } = await mount({ tokens: capped, acting: MEMBER });
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: 'one-too-many' }),
    });
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toEqual({ error: 'token_limit_reached' });
  });

  it('lists only the caller\'s own tokens; scope=all is admin-only', async () => {
    const mine = tokenRow(USER_ID);
    const foreign = tokenRow(OTHER_ID);
    const { url, cookie } = await mount({
      tokens: [mine, foreign],
      acting: MEMBER,
    });

    const own = await fetch(url, { headers: { cookie } });
    expect(own.status).toBe(200);
    const ownBody = (await own.json()) as Array<{ id: string }>;
    expect(ownBody.map((dto) => dto.id)).toEqual([mine.id]);

    const allAsMember = await fetch(`${url}?scope=all`, { headers: { cookie } });
    expect(allAsMember.status).toBe(403);
    await expect(allAsMember.json()).resolves.toEqual({ error: 'forbidden' });

    const bogus = await fetch(`${url}?scope=bogus`, { headers: { cookie } });
    expect(bogus.status).toBe(400);

    const adminMount = await mount({ tokens: [mine, foreign], acting: ADMIN });
    const allAsAdmin = await fetch(`${adminMount.url}?scope=all`, {
      headers: { cookie: adminMount.cookie },
    });
    expect(allAsAdmin.status).toBe(200);
    const allBody = (await allAsAdmin.json()) as Array<{ id: string }>;
    expect(allBody.map((dto) => dto.id).sort()).toEqual([mine.id, foreign.id].sort());
  });

  it('revokes by ownership: owner yes, stranger 403, admin yes', async () => {
    const mine = tokenRow(USER_ID);
    const foreign = tokenRow(OTHER_ID);
    const { url, cookie, tokenStore } = await mount({
      tokens: [mine, foreign],
      acting: MEMBER,
    });

    const stranger = await fetch(`${url}/${foreign.id}`, { method: 'DELETE', headers: { cookie } });
    expect(stranger.status).toBe(403);
    await expect(stranger.json()).resolves.toEqual({ error: 'forbidden' });

    const missing = await fetch(`${url}/${randomUUID()}`, { method: 'DELETE', headers: { cookie } });
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toEqual({ error: 'not_found' });

    const malformed = await fetch(`${url}/not-a-uuid`, { method: 'DELETE', headers: { cookie } });
    expect(malformed.status).toBe(400);

    const own = await fetch(`${url}/${mine.id}`, { method: 'DELETE', headers: { cookie } });
    expect(own.status).toBe(204);
    expect(tokenStore.rows.map((row) => row.id)).toEqual([foreign.id]);

    const adminMount = await mount({ tokens: [foreign], acting: ADMIN });
    const adminRevoke = await fetch(`${adminMount.url}/${foreign.id}`, {
      method: 'DELETE',
      headers: { cookie: adminMount.cookie },
    });
    expect(adminRevoke.status).toBe(204);
  });

  it('carries a bearer token end to end: create, use, revoke, rejected', async () => {
    const { url, cookie } = await mount({ acting: MEMBER });

    // Create over the cookie session, then switch to the bearer credential.
    const created = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: 'agent' }),
    });
    const body = (await created.json()) as { token: { id: string }; plaintext: string };

    const authed = await fetch(url, {
      headers: { authorization: `Bearer ${body.plaintext}` },
    });
    expect(authed.status).toBe(200);
    const list = (await authed.json()) as Array<{ id: string }>;
    expect(list.map((dto) => dto.id)).toEqual([body.token.id]);

    // Revoking the token ends it immediately — the next bearer request 401s.
    const revoked = await fetch(`${url}/${body.token.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${body.plaintext}` },
    });
    expect(revoked.status).toBe(204);
    const after = await fetch(url, { headers: { authorization: `Bearer ${body.plaintext}` } });
    expect(after.status).toBe(401);
  });
});