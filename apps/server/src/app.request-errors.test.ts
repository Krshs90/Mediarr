/**
 * Request-body error handling on the real createApp (issue #291): the two
 * body mistakes body-parser tags as client errors — malformed JSON and
 * bodies over the express.json limit — answer 400/413 with static codes
 * instead of a 500 plus a logged stack trace, and a well-formed body still
 * reaches routing.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import type { ModuleContext } from '@mediarr/module-api';
import { createApp } from './app.js';
import type { ServerConfig } from './config.js';
import type { SessionStore } from './auth/sessions.js';
import { createLogger } from './lib/logger.js';
import { createModuleRegistry } from './modules/registry.js';

const CONFIG: ServerConfig = {
  nodeEnv: 'test',
  port: 0,
  databaseUrl: 'postgres://unused-in-tests',
  redisUrl: 'redis://unused-in-tests',
  logLevel: 'fatal',
  trustProxyHops: 1,
  loginRateLimitMax: 3,
  loginRateLimitWindowSeconds: 900,
  loginLockoutBaseSeconds: 60,
  loginLockoutMaxSeconds: 3600,
};

// Nothing below reaches a route handler: the two error cases die inside
// express.json() before routing, and the pass-through case lands on the 404
// catch-all — so the deps stay empty shells.
let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function start(): Promise<string> {
  const app = createApp({
    db: {} as unknown as MediarrDb,
    redis: {} as unknown as Redis,
    store: {} as unknown as SessionStore,
    config: CONFIG,
    logger: createLogger(CONFIG),
    registry: createModuleRegistry(),
    moduleCtx: {} as unknown as ModuleContext,
    startedAt: 0,
    enqueueJob: vi.fn(),
  });
  const listening = app.listen(0, '127.0.0.1');
  server = listening;
  await new Promise<void>((resolve) => listening.once('listening', resolve));
  const { port } = listening.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

describe('request-body error handling (issue #291)', () => {
  it('answers 400 invalid_json for a malformed JSON body', async () => {
    const base = await start();
    const res = await fetch(`${base}/api/v1/nowhere`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"username": ',
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_json' });
  });

  it('answers 413 payload_too_large for a body over the 1mb limit', async () => {
    const base = await start();
    const res = await fetch(`${base}/api/v1/nowhere`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ data: 'x'.repeat(1_100_000) }),
    });
    expect(res.status).toBe(413);
    await expect(res.json()).resolves.toEqual({ error: 'payload_too_large' });
  });

  it('lets a well-formed body through to routing', async () => {
    const base = await start();
    const res = await fetch(`${base}/api/v1/nowhere`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'mallory' }),
    });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'not_found' });
  });
});