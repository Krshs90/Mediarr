import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { filenameAttributionRoutes } from './routes.js';
import type { FilenameAttributionStore } from './store.js';

const servers: Server[] = [];

/** In-memory store stand-in; same seam as the episode-naming route tests. */
function createFakeStore(initial: boolean | null = null): FilenameAttributionStore {
  let enabled = initial;
  return {
    async getEnabled() {
      return enabled ?? false;
    },
    async setEnabled(value) {
      enabled = value;
    },
  };
}

async function mount(): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use('/tv/filename-attribution', filenameAttributionRoutes({ store: createFakeStore() }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    // Mirrors the server's error handler: static code only.
    expect(error.message).toBeTruthy();
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

function put(url: string, body: unknown) {
  return fetch(`${url}/tv/filename-attribution`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('GET /tv/filename-attribution', () => {
  it('answers enabled:false until one is stored', async () => {
    const url = await mount();
    const res = await fetch(`${url}/tv/filename-attribution`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ enabled: false });
  });
});

describe('PUT /tv/filename-attribution', () => {
  it('stores enabled:true and echoes it', async () => {
    const url = await mount();
    const res = await put(url, { enabled: true });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ enabled: true });

    const after = await fetch(`${url}/tv/filename-attribution`);
    await expect(after.json()).resolves.toEqual({ enabled: true });
  });

  it('stores enabled:false again and echoes it', async () => {
    const url = await mount();
    await put(url, { enabled: true });
    const res = await put(url, { enabled: false });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ enabled: false });

    const after = await fetch(`${url}/tv/filename-attribution`);
    await expect(after.json()).resolves.toEqual({ enabled: false });
  });

  it('rejects a missing enabled flag with 400 invalid_request', async () => {
    const url = await mount();
    const res = await put(url, {});
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
  });

  it('rejects a non-boolean enabled with 400 invalid_request', async () => {
    const url = await mount();
    const res = await put(url, { enabled: 'yes' });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });

    // The rejected write never touched the stored value.
    const after = await fetch(`${url}/tv/filename-attribution`);
    await expect(after.json()).resolves.toEqual({ enabled: false });
  });
});