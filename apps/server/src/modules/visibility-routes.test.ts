import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { moduleVisibilityRoutes } from './visibility-routes.js';
import type { ModuleVisibilityStore } from './visibility.js';
import type { SessionData } from '../auth/sessions.js';

const servers: Server[] = [];

/** In-memory store stand-in; same seam as the filename-attribution tests. */
function createFakeStore(initial: string[] | null = null) {
  let hidden = initial;
  const setHiddenCalls: string[][] = [];
  const store: ModuleVisibilityStore = {
    async getHidden() {
      return hidden ?? [];
    },
    async setHidden(value) {
      hidden = value;
      setHiddenCalls.push(value);
    },
  };
  return { store, setHiddenCalls };
}

interface MountOptions {
  /** Installs a session like requireAuth would, so the PUT's admin gate runs. */
  role?: 'admin' | 'user';
  initial?: string[] | null;
}

async function mount(options: MountOptions = {}) {
  const { store, setHiddenCalls } = createFakeStore(options.initial ?? null);
  const app = express();
  app.use(express.json());
  // Captured outside the callback so the narrowing survives into it.
  const role = options.role;
  if (role !== undefined) {
    app.use((req: Request, _res: Response, next: NextFunction) => {
      req.session = {
        userId: 'u1',
        username: 'tester',
        role,
        epoch: '0',
        createdAt: '2026-12-20T00:00:00.000Z',
      } satisfies SessionData;
      next();
    });
  }
  // requireAuth itself is applied at the app.ts mount, not here — the GET
  // answers without a session on purpose; the PUT's requireAdmin is
  // route-local and IS exercised below.
  app.use('/modules/visibility', moduleVisibilityRoutes({ store }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    // Mirrors the server's error handler: static code only.
    expect(error.message).toBeTruthy();
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return { url: `http://127.0.0.1:${port}`, setHiddenCalls };
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

function put(url: string, body: unknown) {
  return fetch(`${url}/modules/visibility`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('GET /api/v1/modules/visibility', () => {
  it('answers an empty list until one is stored', async () => {
    const { url } = await mount();
    const res = await fetch(`${url}/modules/visibility`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ hidden: [] });
  });

  it('answers the stored list', async () => {
    const { url } = await mount({ initial: ['books'] });
    const res = await fetch(`${url}/modules/visibility`);
    await expect(res.json()).resolves.toEqual({ hidden: ['books'] });
  });
});

describe('PUT /api/v1/modules/visibility', () => {
  it('answers 403 without a session and for non-admins', async () => {
    const { url, setHiddenCalls } = await mount();
    const noSession = await put(url, { hidden: ['books'] });
    expect(noSession.status).toBe(403);
    await expect(noSession.json()).resolves.toEqual({ error: 'forbidden' });

    const { url: userUrl, setHiddenCalls: userCalls } = await mount({ role: 'user' });
    const asUser = await put(userUrl, { hidden: ['books'] });
    expect(asUser.status).toBe(403);
    await expect(asUser.json()).resolves.toEqual({ error: 'forbidden' });

    // The rejected writes never touched the stored value.
    expect(setHiddenCalls).toEqual([]);
    expect(userCalls).toEqual([]);
  });

  it('stores the list and echoes it (admin)', async () => {
    const { url } = await mount({ role: 'admin' });
    const res = await put(url, { hidden: ['books', 'music'] });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ hidden: ['books', 'music'] });

    const after = await fetch(`${url}/modules/visibility`);
    await expect(after.json()).resolves.toEqual({ hidden: ['books', 'music'] });
  });

  it('dedupes the list, keeping first-seen order (admin)', async () => {
    const { url, setHiddenCalls } = await mount({ role: 'admin' });
    const res = await put(url, { hidden: ['tv', 'books', 'tv'] });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ hidden: ['tv', 'books'] });
    expect(setHiddenCalls).toEqual([['tv', 'books']]);
  });

  it('clears the list with an empty array (admin)', async () => {
    const { url } = await mount({ role: 'admin', initial: ['books'] });
    const res = await put(url, { hidden: [] });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ hidden: [] });

    const after = await fetch(`${url}/modules/visibility`);
    await expect(after.json()).resolves.toEqual({ hidden: [] });
  });

  it('rejects malformed bodies with 400 invalid_request (admin)', async () => {
    const { url, setHiddenCalls } = await mount({ role: 'admin', initial: ['books'] });
    const bodies: unknown[] = [
      {},
      { hidden: 'books' },
      // Ids are lowercase slugs — shape is validated, not registry
      // membership (#166); these fail.
      { hidden: ['TV'] },
      { hidden: ['tv shows'] },
      { hidden: ['-tv'] },
      { hidden: [''] },
      // Over the shared cap.
      { hidden: Array.from({ length: 17 }, (_, index) => `m${index}`) },
    ];
    for (const body of bodies) {
      const res = await put(url, body);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    // None of the rejected writes touched the stored value.
    expect(setHiddenCalls).toEqual([]);
    const after = await fetch(`${url}/modules/visibility`);
    await expect(after.json()).resolves.toEqual({ hidden: ['books'] });
  });
});