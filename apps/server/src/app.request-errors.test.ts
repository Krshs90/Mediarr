/**
 * Request-body error handling on the real createApp (issue #291): the two
 * body mistakes body-parser tags as client errors — malformed JSON and
 * bodies over the express.json limit — answer 400/413 with static codes
 * instead of a 500 plus a logged stack trace, leave exactly one access line
 * each, and a well-formed body still reaches routing.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import type { Redis } from 'ioredis';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import type { ModuleContext } from '@mediarr/module-api';
import { createImportLock } from './download-import/lock.js';
import { createApp, type AppDeps } from './app.js';
import type { ServerConfig } from './config.js';
import type { SessionStore } from './auth/sessions.js';
import { createLogger, type Logger } from './lib/logger.js';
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

async function start(logger: Logger = createLogger(CONFIG)): Promise<string> {
  const app = createApp({
    db: {} as unknown as MediarrDb,
    redis: {} as unknown as Redis,
    store: {} as unknown as SessionStore,
    config: CONFIG,
    logger,
    registry: createModuleRegistry(),
    moduleCtx: {} as unknown as ModuleContext,
    metadataProviders: {} as unknown as AppDeps['metadataProviders'],
    startedAt: 0,
    importLock: createImportLock(),
    enqueueJob: vi.fn(),
  });
  const listening = app.listen(0, '127.0.0.1');
  server = listening;
  await new Promise<void>((resolve) => listening.once('listening', resolve));
  const { port } = listening.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

interface LogEntry {
  level: number;
  msg: string;
  res?: { statusCode?: number };
}

/** A logger writing parsed entries into an array instead of stdout. */
function createCapturedLogger(): { logger: Logger; entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      entries.push(JSON.parse(String(chunk)) as LogEntry);
      callback();
    },
  });
  return { logger: pino({ level: 'info' }, sink), entries };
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

  it.each([
    ['malformed', '{"username": ', 400],
    ['oversized', JSON.stringify({ data: 'x'.repeat(1_100_000) }), 413],
  ])('records a %s body as one access line and no error', async (_kind, body, status) => {
    const { logger, entries } = createCapturedLogger();
    const base = await start(logger);
    const res = await fetch(`${base}/api/v1/nowhere`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(res.status).toBe(status);
    // pino-http logs on the response 'finish' event, which can land just
    // after the client has the body.
    await vi.waitFor(() => expect(entries.length).toBeGreaterThan(0));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: pino.levels.values.info,
      msg: 'request completed',
      res: { statusCode: status },
    });
  });
});
