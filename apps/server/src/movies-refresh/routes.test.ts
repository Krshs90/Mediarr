import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { JOB_NAMES } from '@mediarr/queue';
import {
  createMoviesMetadataRefreshTrigger,
  moviesMetadataRefreshRoutes,
  type MovieMetadataRefreshEnqueue,
} from './routes.js';

const servers: Server[] = [];

async function mount(deps: {
  triggerRefresh: () => Promise<string>;
  providerConfigured?: boolean;
}): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use(
    '/movies',
    moviesMetadataRefreshRoutes({
      triggerRefresh: deps.triggerRefresh,
      providerConfigured: deps.providerConfigured ?? true,
    }),
  );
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

describe('createMoviesMetadataRefreshTrigger', () => {
  it('enqueues movie.metadata-refresh under a fixed dedupe id with removal policies', async () => {
    const enqueueJob = vi.fn<MovieMetadataRefreshEnqueue>(async () => 'job-1');
    const jobId = await createMoviesMetadataRefreshTrigger(enqueueJob)();

    expect(jobId).toBe('job-1');
    expect(enqueueJob).toHaveBeenCalledWith(
      JOB_NAMES.movieMetadataRefresh,
      {},
      { jobId: 'movie-metadata-refresh', removeOnComplete: true, removeOnFail: true },
    );
  });
});

describe('POST /movies/metadata/refresh', () => {
  it('answers 202 with the job id that will run', async () => {
    const url = await mount({ triggerRefresh: async () => 'job-42' });
    const res = await fetch(`${url}/movies/metadata/refresh`, { method: 'POST' });

    expect(res.status).toBe(202);
    await expect(res.json()).resolves.toEqual({ jobId: 'job-42' });
  });

  it('answers 503 provider_not_configured without a TMDB API key', async () => {
    const triggerRefresh = vi.fn(async () => 'job-42');
    const url = await mount({ triggerRefresh, providerConfigured: false });
    const res = await fetch(`${url}/movies/metadata/refresh`, { method: 'POST' });

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: 'provider_not_configured' });
    expect(triggerRefresh).not.toHaveBeenCalled();
  });

  it('propagates trigger failures to the error handler', async () => {
    const app = express();
    app.use(express.json());
    app.use(
      '/movies',
      moviesMetadataRefreshRoutes({
        triggerRefresh: async () => {
          throw new Error('redis down');
        },
        providerConfigured: true,
      }),
    );
    app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
      res.status(500).json({ error: 'internal_error' });
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    servers.push(server);

    const res = await fetch(`http://127.0.0.1:${port}/movies/metadata/refresh`, {
      method: 'POST',
    });
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: 'internal_error' });
  });
});