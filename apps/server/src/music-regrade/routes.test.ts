import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { JOB_NAMES } from '@mediarr/queue';
import { createMusicRegradeTrigger, musicRegradeRoutes, type MusicRegradeEnqueue } from './routes.js';

const servers: Server[] = [];

async function mount(triggerRegrade: () => Promise<string>): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use('/music', musicRegradeRoutes({ triggerRegrade }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

afterAll(async () => {
  await Promise.all(
    servers.map(
      (server) => new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
});

describe('createMusicRegradeTrigger', () => {
  it('enqueues music.regrade under a fixed dedupe id with removal policies', async () => {
    const enqueueJob = vi.fn<MusicRegradeEnqueue>(async () => 'job-1');
    const jobId = await createMusicRegradeTrigger(enqueueJob)();

    expect(jobId).toBe('job-1');
    expect(enqueueJob).toHaveBeenCalledWith(
      JOB_NAMES.musicRegrade,
      {},
      { jobId: 'music-regrade', removeOnComplete: true, removeOnFail: true },
    );
  });
});

describe('POST /music/regrade', () => {
  it('answers 202 with the job id that will run', async () => {
    const url = await mount(async () => 'job-42');
    const res = await fetch(`${url}/music/regrade`, { method: 'POST' });

    expect(res.status).toBe(202);
    await expect(res.json()).resolves.toEqual({ jobId: 'job-42' });
  });

  it('propagates trigger failures to the error handler', async () => {
    const app = express();
    app.use(express.json());
    app.use(
      '/music',
      musicRegradeRoutes({
        triggerRegrade: async () => {
          throw new Error('redis down');
        },
      }),
    );
    app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
      res.status(500).json({ error: 'internal_error' });
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    servers.push(server);

    const res = await fetch(`http://127.0.0.1:${port}/music/regrade`, { method: 'POST' });
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: 'internal_error' });
  });
});