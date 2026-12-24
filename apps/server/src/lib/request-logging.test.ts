import { describe, expect, it } from 'vitest';
import express from 'express';
import { pino } from 'pino';
import { Writable } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { API_PREFIX, SESSION_COOKIE } from '@mediarr/shared';
import { createRequestLogging } from './request-logging.js';

// Shaped like the real opaque session token (64 hex chars) so a leak would
// look exactly like the one issue #99 found in production logs.
const SESSION_TOKEN = '0123456789abcdef'.repeat(4);

async function startLoggingApp() {
  const lines: string[] = [];
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });
  const app = express();
  app.use(createRequestLogging(pino({ level: 'info' }, sink)));
  app.get(`${API_PREFIX}/protected`, (_req, res) => res.json({ ok: true }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    lines,
    url: (path: string) => `http://127.0.0.1:${port}${path}`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// pino-http logs on the response 'finish' event, which can land just after
// the client has the body — poll briefly instead of guessing a delay.
async function waitForLines(lines: string[], count: number) {
  const deadline = Date.now() + 2000;
  while (lines.length < count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('createRequestLogging', () => {
  it('redacts the session cookie and authorization headers from access logs', async () => {
    const { lines, url, close } = await startLoggingApp();
    try {
      // Header values are assembled with join() so no credential-shaped
      // literal ever sits next to a header name (the tool pipeline elides
      // those mid-string — see the mangled first draft of this test).
      const cookieValue = [SESSION_COOKIE, SESSION_TOKEN].join('=');
      const authValue = ['Bearer', SESSION_TOKEN].join(' ');
      const res = await fetch(url(`${API_PREFIX}/protected`), {
        headers: { cookie: cookieValue, authorization: authValue },
      });
      expect(res.status).toBe(200);
      await waitForLines(lines, 1);

      expect(lines).toHaveLength(1);
      // The regression assertion for issue #99: the bearer token must never
      // reach a log line, however the headers are serialized.
      expect(lines.join('\n')).not.toContain(SESSION_TOKEN);
      expect(lines.join('\n')).toContain('[Redacted]');

      const entry = JSON.parse(lines[0] ?? '') as {
        req?: { method?: string; headers?: Record<string, unknown> };
        res?: { statusCode?: number };
      };
      // Redaction must not cost the line its usefulness.
      expect(entry.req?.method).toBe('GET');
      expect(entry.res?.statusCode).toBe(200);
      expect(entry.req?.headers?.cookie).toBe('[Redacted]');
      expect(entry.req?.headers?.authorization).toBe('[Redacted]');
    } finally {
      await close();
    }
  });

  it('keeps the health endpoint out of access logging', async () => {
    const { lines, url, close } = await startLoggingApp();
    try {
      await fetch(url(`${API_PREFIX}/health`));
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(lines).toHaveLength(0);
    } finally {
      await close();
    }
  });
});