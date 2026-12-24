/**
 * Media-server management route guards (issue #291): a non-uuid :id must
 * answer 400 invalid_request before the service is reached — in production
 * the raw param would hit Postgres as an invalid-uuid query error and
 * surface as a 500. The stubs throw, so a missing guard fails loudly
 * instead of answering 204/202.
 */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { LibraryService } from '../libraries/service.js';
import { mediaServerRoutes } from './routes.js';
import type { MediaServerService } from './service.js';

const servers: Server[] = [];

async function mount(
  service: MediaServerService,
  sync: Pick<LibraryService, 'triggerServer'>,
): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use('/media-servers', mediaServerRoutes({ service, sync }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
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

describe('media-server route id guards (issue #291)', () => {
  it('answers 400 invalid_request for a non-uuid id on every /:id route', async () => {
    const update = vi.fn(async () => {
      throw new Error('update must not be reached for a malformed id');
    });
    const remove = vi.fn(async () => {
      throw new Error('remove must not be reached for a malformed id');
    });
    const probe = vi.fn(async () => {
      throw new Error('test must not be reached for a malformed id');
    });
    const triggerServer = vi.fn(async () => {
      throw new Error('triggerServer must not be reached for a malformed id');
    });
    const url = await mount(
      { update, remove, test: probe } as unknown as MediaServerService,
      { triggerServer } as unknown as Pick<LibraryService, 'triggerServer'>,
    );

    const put = await fetch(`${url}/media-servers/not-a-uuid`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Main',
        type: 'jellyfin',
        url: 'http://jellyfin.example.org:8096',
      }),
    });
    expect(put.status).toBe(400);
    await expect(put.json()).resolves.toEqual({ error: 'invalid_request' });

    const del = await fetch(`${url}/media-servers/not-a-uuid`, { method: 'DELETE' });
    expect(del.status).toBe(400);
    await expect(del.json()).resolves.toEqual({ error: 'invalid_request' });

    const testRes = await fetch(`${url}/media-servers/not-a-uuid/test`, { method: 'POST' });
    expect(testRes.status).toBe(400);
    await expect(testRes.json()).resolves.toEqual({ error: 'invalid_request' });

    const syncRes = await fetch(`${url}/media-servers/not-a-uuid/sync`, { method: 'POST' });
    expect(syncRes.status).toBe(400);
    await expect(syncRes.json()).resolves.toEqual({ error: 'invalid_request' });

    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    expect(triggerServer).not.toHaveBeenCalled();
  });
});