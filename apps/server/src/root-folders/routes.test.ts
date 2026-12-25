/**
 * Root-folder route guards (issue #291): a non-uuid :id must answer 400
 * invalid_request before the service is reached — in production the raw
 * param would hit Postgres as an invalid-uuid query error and surface as a
 * 500. The stubs throw, so a missing guard fails loudly instead of
 * answering 204.
 */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { rootFolderRoutes } from './routes.js';
import { RootFolderError, type RootFolderService } from './service.js';

const servers: Server[] = [];

async function mount(service: RootFolderService): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use('/root-folders', rootFolderRoutes({ service }));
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

describe('root-folder route id guards (issue #291)', () => {
  it('answers 400 invalid_request for a non-uuid id on every /:id route', async () => {
    const update = vi.fn(async () => {
      throw new Error('update must not be reached for a malformed id');
    });
    const remove = vi.fn(async () => {
      throw new Error('remove must not be reached for a malformed id');
    });
    const url = await mount({ update, remove } as unknown as RootFolderService);

    const put = await fetch(`${url}/root-folders/not-a-uuid`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ moduleId: 'tv', path: '/data/tv' }),
    });
    expect(put.status).toBe(400);
    await expect(put.json()).resolves.toEqual({ error: 'invalid_request' });

    const del = await fetch(`${url}/root-folders/not-a-uuid`, { method: 'DELETE' });
    expect(del.status).toBe(400);
    await expect(del.json()).resolves.toEqual({ error: 'invalid_request' });

    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
});

describe('root-folder save-time path errors (issue #337)', () => {
  it('answers 400 with the static code when the service rejects the path', async () => {
    const create = vi.fn(async () => {
      throw new RootFolderError(400, 'path_not_found');
    });
    const url = await mount({ create } as unknown as RootFolderService);

    const res = await fetch(`${url}/root-folders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ moduleId: 'tv', path: '/data/tv' }),
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'path_not_found' });
    expect(create).toHaveBeenCalledOnce();
  });
});