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
import { createApp } from './app.js';
import type { ServerConfig } from './config.js';
import type { SessionStore } from './auth/sessions.js';
import { createLogger } from './lib/logger.js';
import { createModuleRegistry } from './modules/registry.js';

const MAX_ATTEMPTS = 3;
const PASSWORD = 'correct-password';
const LOGIN_PATH = '/api/v1/auth/login';

const CONFIG: ServerConfig = {
  nodeEnv: 'test',
  port: 0,
  databaseUrl: 'postgres://unused-in-tests',
  redisUrl: 'redis://unused-in-tests',
  logLevel: 'fatal',
  loginRateLimitMax: MAX_ATTEMPTS,
  loginRateLimitWindowSeconds: 900,
  loginLockoutBaseSeconds: 60,
  loginLockoutMaxSeconds: 3600,
};

/**
 * The Redis commands the throttle store issues. `eval` stands in for its one
 * script, a decrement that skips missing and zero counters.
 */
function fakeRedis(): { redis: Redis; counters: Map<string, number> } {
  const counters = new Map<string, number>();
  const redis = {
    set: async (key: string, value: string, _ex: string, _ttl: number, nx?: string) => {
      if (nx === 'NX' && counters.has(key)) return null;
      counters.set(key, Number(value));
      return 'OK';
    },
    incr: async (key: string) => {
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      return next;
    },
    eval: async (_script: string, _numKeys: number, key: string) => {
      const count = counters.get(key) ?? 0;
      if (count > 0) counters.set(key, count - 1);
      return 0;
    },
    ttl: async (key: string) => (counters.has(key) ? 900 : -2),
    del: async (key: string) => (counters.delete(key) ? 1 : 0),
  };
  return { redis: redis as unknown as Redis, counters };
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

async function start() {
  const { redis, counters } = fakeRedis();
  const app = createApp({
    db: fakeDb(),
    redis,
    store: fakeSessionStore(),
    config: CONFIG,
    logger: createLogger(CONFIG),
    registry: createModuleRegistry(),
    moduleCtx: {} as ModuleContext,
    startedAt: 0,
    enqueueJob: vi.fn(),
  });
  const listening = app.listen(0, '127.0.0.1');
  server = listening;
  await new Promise<void>((resolve) => listening.once('listening', resolve));
  const base = `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;
  const login = async (username: string, password: string, path = LOGIN_PATH) => {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    await res.arrayBuffer();
    return res.status;
  };
  return { base, counters, login };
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
