/**
 * Regression tests for issue #290: the throttle middleware counted login
 * attempts under the lowercased username, but the login route cleared the
 * counters under the username as typed. For accounts like `Admin`, a
 * successful login never reset the counted key, so even correct logins
 * accumulated until they tripped a 429. Both sides now use the exact
 * username, matching the case-sensitive account lookup. These mount the
 * throttle middleware and the auth router the way app.ts wires them and
 * drive POST /login with successful logins for a mixed-case account.
 */
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response as ExpressResponse } from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import type { ServerConfig } from '../config.js';
import type { Logger } from '../lib/logger.js';
import {
  createLoginThrottle,
  type LoginThrottleOptions,
  type LoginThrottleStore,
} from '../lib/login-throttle.js';
import type { SessionStore } from './sessions.js';

const { compare } = vi.hoisted(() => ({
  // Always reports the password correct: these tests only exercise
  // successful logins, and the throttle wiring is what is under test.
  compare: vi.fn(async (_password: string, _hash: string) => true),
}));

vi.mock('bcryptjs', () => ({
  default: {
    compare,
  },
}));

const { authRoutes } = await import('./routes.js');

/** Small limit so a stuck counter trips fast (production: 15 min / 10). */
const OPTIONS: LoginThrottleOptions = {
  windowSeconds: 900,
  maxAttempts: 3,
  lockoutBaseSeconds: 60,
  lockoutMaxSeconds: 3600,
};

const CONFIG: ServerConfig = {
  nodeEnv: 'test',
  port: 0,
  databaseUrl: 'postgres://unused-in-tests',
  redisUrl: 'redis://unused-in-tests',
  logLevel: 'warn',
  trustProxyHops: 1,
  loginRateLimitMax: OPTIONS.maxAttempts,
  loginRateLimitWindowSeconds: OPTIONS.windowSeconds,
  loginLockoutBaseSeconds: OPTIONS.lockoutBaseSeconds,
  loginLockoutMaxSeconds: OPTIONS.lockoutMaxSeconds,
};

/**
 * In-memory throttle store, mirroring login-throttle.test.ts: key prefixes
 * are part of the module's contract, so they appear as literals on purpose.
 */
function createFakeThrottleStore(): LoginThrottleStore & {
  keys: Map<string, { value: string; ttl: number }>;
} {
  const keys = new Map<string, { value: string; ttl: number }>();
  return {
    keys,
    async incr(key, windowSeconds) {
      const entry = keys.get(key);
      if (!entry) {
        keys.set(key, { value: '1', ttl: windowSeconds });
        return 1;
      }
      const count = Number(entry.value) + 1;
      entry.value = String(count);
      return count;
    },
    async decr(key) {
      const entry = keys.get(key);
      if (entry && Number(entry.value) > 0) entry.value = String(Number(entry.value) - 1);
    },
    async ttl(key) {
      return keys.get(key)?.ttl ?? -2;
    },
    async set(key, value, ttlSeconds) {
      keys.set(key, { value, ttl: ttlSeconds });
    },
    async del(key) {
      keys.delete(key);
    },
  };
}

/** In-memory SessionStore — the sessions.ts interface without Redis. */
function fakeSessionStore(): SessionStore & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    get: async (key) => entries.get(key) ?? null,
    set: async (key, value) => {
      entries.set(key, value);
    },
    del: async (key) => {
      entries.delete(key);
    },
  };
}

/** Minimal drizzle-chain stand-in: select().from().where().limit() → rows. */
function fakeDb(rows: Array<Record<string, unknown>>): MediarrDb {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => rows,
        }),
      }),
    }),
  } as unknown as MediarrDb;
}

/** The account from the issue report: created with a capital letter. */
function mixedCaseRow(): Record<string, unknown> {
  return {
    id: randomUUID(),
    username: 'Admin',
    passwordHash: '$2b$10$notusedbecausethecomparisonismockedxx',
    role: 'user',
    createdAt: new Date('2026-12-22T00:00:00Z'),
  };
}

const servers: Server[] = [];

async function mount(): Promise<{
  url: string;
  throttleStore: ReturnType<typeof createFakeThrottleStore>;
}> {
  const throttleStore = createFakeThrottleStore();
  const sessionStore = fakeSessionStore();
  const throttle = createLoginThrottle({
    store: throttleStore,
    options: OPTIONS,
    logger: { warn: vi.fn() } as unknown as Logger,
  });
  const app = express();
  // Mirrors app.ts: JSON bodies parsed first, then the throttle middleware
  // mounted in front of the auth router so every attempt is counted.
  app.use(express.json());
  app.use('/api/v1/auth/login', throttle.middleware);
  app.use(
    '/api/v1/auth',
    authRoutes({
      db: fakeDb([mixedCaseRow()]),
      store: sessionStore,
      config: CONFIG,
      logger: { warn: vi.fn() } as unknown as Logger,
      onLoginSuccess: (who) => throttle.recordSuccess(who),
      users: { changeOwnPassword: vi.fn() },
    }),
  );
  app.use((error: Error, _req: Request, res: ExpressResponse, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return { url: `http://127.0.0.1:${port}/api/v1/auth/login`, throttleStore };
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

async function login(url: string, username: string): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'correct-password' }),
  });
}

describe('login throttle success clearing (issue #290)', () => {
  it('never locks a mixed-case account out with successful logins', async () => {
    const { url, throttleStore } = await mount();

    // More correct logins than maxAttempts: before the fix the counted
    // key was never cleared, so attempt 4 — and every later one — answered
    // 429 instead of 200.
    for (let attempt = 1; attempt <= OPTIONS.maxAttempts + 3; attempt += 1) {
      const res = await login(url, 'Admin');
      expect(res.status, `attempt ${attempt}`).toBe(200);
      await expect(res.json()).resolves.toMatchObject({ user: { username: 'Admin' } });
    }

    // Only the IP counter is left, back at zero until its window expires.
    expect([...throttleStore.keys.values()]).toEqual([{ value: '0', ttl: OPTIONS.windowSeconds }]);
    expect([...throttleStore.keys.keys()][0]).toMatch(/^login-throttle:ip:/);
  });

  it("leaves a case-variant account's counter alone", async () => {
    const { url, throttleStore } = await mount();
    // Wrong guesses already counted against the separate account `admin`.
    await throttleStore.incr('login-throttle:user:admin', OPTIONS.windowSeconds);
    await throttleStore.incr('login-throttle:user:admin', OPTIONS.windowSeconds);

    const res = await login(url, 'Admin');
    expect(res.status).toBe(200);

    // Logging in as `Admin` clears only its own counter; otherwise its owner
    // could reset the throttle between batches of guesses at `admin`.
    expect(throttleStore.keys.has('login-throttle:user:Admin')).toBe(false);
    expect(throttleStore.keys.get('login-throttle:user:admin')?.value).toBe('2');
  });
});