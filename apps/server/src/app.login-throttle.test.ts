/**
 * Login throttle wiring, driven over HTTP against the real createApp so the
 * mount path, the middleware order and the success callback are all covered.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import bcrypt from 'bcryptjs';
import type { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import type { ModuleContext } from '@mediarr/module-api';
import { createImportLock } from './download-import/lock.js';
import { createApp, type AppDeps } from './app.js';
import type { ServerConfig } from './config.js';
import type { SessionStore } from './auth/sessions.js';
import { createLogger } from './lib/logger.js';
import { createModuleRegistry } from './modules/registry.js';

const MAX_ATTEMPTS = 3;
const WINDOW_SECONDS = 900;
const PASSWORD = 'correct-password';
const LOGIN_PATH = '/api/v1/auth/login';

const CONFIG: ServerConfig = {
  nodeEnv: 'test',
  port: 0,
  databaseUrl: 'postgres://unused-in-tests',
  redisUrl: 'redis://unused-in-tests',
  logLevel: 'fatal',
  trustProxyHops: 1,
  loginRateLimitMax: MAX_ATTEMPTS,
  loginRateLimitWindowSeconds: WINDOW_SECONDS,
  loginLockoutBaseSeconds: 60,
  loginLockoutMaxSeconds: 3600,
};

interface Counter {
  count: number;
  /** Seconds; -1 for a key with no expiry, as Redis reports it. */
  ttl: number;
}

/**
 * The Redis commands the throttle store issues. `eval` stands in for its two
 * scripts, told apart by the command only one of them contains: the
 * increment that arms a missing TTL, and the decrement that skips missing
 * and zero counters.
 */
function fakeRedis() {
  const counters = new Map<string, Counter>();
  const redis = {
    set: async (key: string, value: string, _ex: string, ttl: number, nx?: string) => {
      if (nx === 'NX' && counters.has(key)) return null;
      counters.set(key, { count: Number(value), ttl });
      return 'OK';
    },
    incr: async (key: string) => {
      const entry = counters.get(key) ?? { count: 0, ttl: -1 };
      entry.count += 1;
      counters.set(key, entry);
      return entry.count;
    },
    eval: async (script: string, _numKeys: number, key: string, windowSeconds?: number) => {
      const entry = counters.get(key);
      if (script.includes("'DECR'")) {
        if (entry && entry.count > 0) entry.count -= 1;
        return 0;
      }
      const next = entry ?? { count: 0, ttl: -1 };
      next.count += 1;
      if (next.ttl < 0) next.ttl = Number(windowSeconds);
      counters.set(key, next);
      return next.count;
    },
    ttl: async (key: string) => counters.get(key)?.ttl ?? -2,
    del: async (key: string) => (counters.delete(key) ? 1 : 0),
  };
  return { redis, counters };
}

function fakeSessionStore(): SessionStore {
  const entries = new Map<string, string>();
  return {
    get: async (key) => entries.get(key) ?? null,
    set: async (key, value) => {
      entries.set(key, value);
    },
    del: async (key) => {
      entries.delete(key);
    },
  };
}

/** Every username resolves to one account; only the password decides. */
function fakeDb(): MediarrDb {
  const row = {
    id: '00000000-0000-4000-8000-000000000001',
    username: 'mallory',
    passwordHash: bcrypt.hashSync(PASSWORD, 4),
    role: 'user',
    createdAt: new Date('2026-12-22T00:00:00Z'),
  };
  return {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [row] }) }) }),
  } as unknown as MediarrDb;
}

let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function start(overrides: Partial<ServerConfig> = {}) {
  const { redis, counters } = fakeRedis();
  const app = createApp({
    db: fakeDb(),
    redis: redis as unknown as Redis,
    store: fakeSessionStore(),
    config: { ...CONFIG, ...overrides },
    logger: createLogger(CONFIG),
    registry: createModuleRegistry(),
    moduleCtx: {} as ModuleContext,
    metadataProviders: {} as unknown as AppDeps['metadataProviders'],
    startedAt: 0,
    importLock: createImportLock(),
    enqueueJob: vi.fn(),
  });
  const listening = app.listen(0, '127.0.0.1');
  server = listening;
  await new Promise<void>((resolve) => listening.once('listening', resolve));
  const base = `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;
  const login = async (
    username: string,
    password: string,
    path = LOGIN_PATH,
    headers: Record<string, string> = {},
  ) => {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ username, password }),
    });
    await res.arrayBuffer();
    return res.status;
  };
  /** A failed login arriving with this X-Forwarded-For. */
  const guessVia = (forwardedFor: string, username: string) =>
    login(username, 'wrong', LOGIN_PATH, { 'x-forwarded-for': forwardedFor });
  return { base, redis, counters, login, guessVia };
}

describe('login throttle wiring', () => {
  it('ignores GET requests, so image tags on another site cannot lock an IP out', async () => {
    const { base, counters, login } = await start();
    for (let i = 0; i < MAX_ATTEMPTS + 1; i += 1) {
      const res = await fetch(base + LOGIN_PATH);
      await res.arrayBuffer();
      expect(res.status).not.toBe(429);
    }
    expect(counters.size).toBe(0);
    expect(await login('mallory', PASSWORD)).toBe(200);
  });

  it.each([LOGIN_PATH, `${LOGIN_PATH}/`, '/api/v1/auth/LOGIN', '/API/V1/Auth/Login/'])(
    'throttles POST %s',
    async (path) => {
      const { login } = await start();
      for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
        // 401 proves this spelling reaches the login handler.
        expect(await login(`victim${i}`, 'wrong', path)).toBe(401);
      }
      expect(await login('victim', 'wrong', path)).toBe(429);
    },
  );

  it('keeps failed guesses counted when the same IP logs in successfully', async () => {
    const { login } = await start();
    expect(await login('victim1', 'wrong')).toBe(401);
    expect(await login('victim2', 'wrong')).toBe(401);
    expect(await login('mallory', PASSWORD)).toBe(200);
    expect(await login('victim3', 'wrong')).toBe(401);
    expect(await login('victim4', 'wrong')).toBe(429);
  });

  it('never throttles repeated successful logins from one IP', async () => {
    const { login } = await start();
    for (let i = 0; i < MAX_ATTEMPTS * 3; i += 1) {
      expect(await login('mallory', PASSWORD)).toBe(200);
    }
  });
});

// The bundled nginx always connects last, so X-Forwarded-For ends with the
// address nginx saw: the client, or the outer proxy when there is one.
describe('login throttle client addresses', () => {
  const OUTER_PROXY = '172.18.0.1';

  it('counts clients behind the same outer proxy separately with two hops', async () => {
    const { guessVia } = await start({ trustProxyHops: 2 });
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      expect(await guessVia(`203.0.113.1, ${OUTER_PROXY}`, `victim${i}`)).toBe(401);
    }
    expect(await guessVia(`203.0.113.1, ${OUTER_PROXY}`, 'victim')).toBe(429);
    expect(await guessVia(`203.0.113.2, ${OUTER_PROXY}`, 'someone')).toBe(401);
  });

  it.each([
    { hops: 1, seen: '203.0.113.1' },
    { hops: 2, seen: `203.0.113.1, ${OUTER_PROXY}` },
  ])('ignores an address the client forged with $hops hop(s)', async ({ hops, seen }) => {
    const { guessVia } = await start({ trustProxyHops: hops });
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
      expect(await guessVia(`198.51.100.${i}, ${seen}`, `victim${i}`)).toBe(401);
    }
    expect(await guessVia(`198.51.100.99, ${seen}`, 'victim')).toBe(429);
  });
});

describe('login throttle counter expiry', () => {
  const IP_KEY = 'login-throttle:ip:203.0.113.1';

  it('gives a counter that lost its expiry a new one', async () => {
    const { counters, guessVia } = await start();
    counters.set(IP_KEY, { count: MAX_ATTEMPTS, ttl: -1 });
    expect(await guessVia('203.0.113.1', 'victim')).toBe(429);
    expect(counters.get(IP_KEY)?.ttl).toBe(WINDOW_SECONDS);
  });

  it('does not extend a window that is already running', async () => {
    const { counters, guessVia } = await start();
    counters.set(IP_KEY, { count: 1, ttl: 500 });
    expect(await guessVia('203.0.113.1', 'victim')).toBe(401);
    expect(counters.get(IP_KEY)).toEqual({ count: 2, ttl: 500 });
  });

  it('never leaves a counter without an expiry when the old one lapses mid-attempt', async () => {
    const { redis, counters, guessVia } = await start();
    // The worst moment for the old window to end: right after a separate SET.
    const { set } = redis;
    redis.set = async (key, ...rest) => {
      const result = await set(key, ...rest);
      counters.delete(key);
      return result;
    };
    expect(await guessVia('203.0.113.1', 'victim')).toBe(401);
    expect(counters.get(IP_KEY)).toEqual({ count: 1, ttl: WINDOW_SECONDS });
  });
});
