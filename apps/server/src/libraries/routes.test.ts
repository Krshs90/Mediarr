/**
 * Library route guards (issue #291): a non-uuid :id must answer 400
 * invalid_request before the sync trigger is reached — in production the
 * raw param would hit Postgres as an invalid-uuid query error and surface
 * as a 500. The stub throws, so a missing guard fails loudly instead of
 * answering 202.
 */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { libraryRoutes } from './routes.js';
import type { LibraryService } from './service.js';

const servers: Server[] = [];

async function mount(service: LibraryService): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use('/libraries', libraryRoutes({ service }));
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

describe('library route id guards (issue #291)', () => {
  it('answers 400 invalid_request for a non-uuid id on the sync trigger', async () => {
    const triggerLibrary = vi.fn(async () => {
      throw new Error('triggerLibrary must not be reached for a malformed id');
    });
    const url = await mount({ triggerLibrary } as unknown as LibraryService);

    const res = await fetch(`${url}/libraries/not-a-uuid/sync`, { method: 'POST' });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });

    expect(triggerLibrary).not.toHaveBeenCalled();
  });
});