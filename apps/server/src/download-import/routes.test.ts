import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { JOB_NAMES } from '@mediarr/queue';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  createDownloadImportTrigger,
  downloadImportRoutes,
} from './routes.js';
import type { DownloadImportRetryResult } from './pipeline.js';
import type { DownloadImportSettingsStore } from './settings.js';
import type { DownloadImportRow, DownloadImportStore } from './store.js';

/**
 * The download-import API surface (#32): the report list, the manual
 * sweep trigger, and the settings get/put — mounted under
 * /api/v1/download-imports in app.ts (admin-only there; these tests
 * exercise the router itself, same posture as every other routes test).
 */

const servers: Server[] = [];

/** A valid row id — the retry route validates :id as a uuid (#281). */
const ROW_ID = '11111111-1111-4111-8111-111111111111';

function seedRow(overrides: Partial<DownloadImportRow> = {}): DownloadImportRow {
  return {
    id: 'row-1',
    clientId: 'client-1',
    torrentId: 'hash-1',
    name: 'Show.S01E01.1080p',
    moduleId: 'tv',
    status: 'imported',
    reason: null,
    filesImported: 1,
    filesSkipped: 0,
    createdAt: new Date('2026-12-18T10:00:00Z'),
    ...overrides,
  };
}

function createFakeStore(rows: DownloadImportRow[] = []): DownloadImportStore {
  return {
    async record() {
      return null;
    },
    async list(limit) {
      return rows.slice(0, limit);
    },
    async get(id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async trackedTorrents() {
      return new Map();
    },
    async pendingScans() {
      return [];
    },
    async clearPendingScans() {},
  };
}

function createFakeSettings(initial: { mode: 'hardlink' | 'move'; fileMode: string | null }): DownloadImportSettingsStore {
  const state = { ...initial };
  return {
    async getSettings() {
      return { ...state };
    },
    async setMode(mode) {
      state.mode = mode;
    },
    async setFileMode(fileMode) {
      state.fileMode = fileMode;
    },
  };
}

async function mount(deps: {
  store: DownloadImportStore;
  settings: DownloadImportSettingsStore;
  triggerSweep: () => Promise<string>;
  retryImport?: (row: DownloadImportRow) => Promise<DownloadImportRetryResult>;
}): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use(
    '/download-imports',
    downloadImportRoutes({
      ...deps,
      retryImport: deps.retryImport ?? (async () => ({ kind: 'retried', row: null })),
    }),
  );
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

describe('download-import routes', () => {
  it('lists import outcomes newest first, limited', async () => {
    const store = createFakeStore([
      seedRow(),
      seedRow({
        id: 'row-2',
        torrentId: 'hash-2',
        status: 'failed',
        reason: 'unparseable',
        moduleId: null,
        filesImported: 0,
        filesSkipped: 2,
        createdAt: new Date('2026-12-18T11:00:00Z'),
      }),
    ]);
    const base = await mount({
      store,
      settings: createFakeSettings({ mode: 'hardlink', fileMode: null }),
      triggerSweep: async () => 'job-1',
    });

    const res = await fetch(`${base}/download-imports`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { imports: Array<Record<string, unknown>> };
    expect(body.imports).toHaveLength(2);
    expect(body.imports[0]).toMatchObject({
      id: 'row-1',
      torrentId: 'hash-1',
      status: 'imported',
      reason: null,
      filesImported: 1,
      createdAt: '2026-12-18T10:00:00.000Z',
    });
    expect(body.imports[1]).toMatchObject({
      id: 'row-2',
      status: 'failed',
      reason: 'unparseable',
      moduleId: null,
    });

    const limited = await fetch(`${base}/download-imports?limit=1`);
    const limitedBody = (await limited.json()) as { imports: Array<Record<string, unknown>> };
    expect(limitedBody.imports).toHaveLength(1);
  });

  it('rejects malformed limit values with 400', async () => {
    const base = await mount({
      store: createFakeStore(),
      settings: createFakeSettings({ mode: 'hardlink', fileMode: null }),
      triggerSweep: async () => 'job-1',
    });
    for (const query of ['?limit=0', '?limit=501', '?limit=abc']) {
      const res = await fetch(`${base}/download-imports${query}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_request' });
    }
  });

  it('triggers a sweep with 202 and the job id', async () => {
    const triggerSweep = vi.fn(async () => 'download-import');
    const base = await mount({
      store: createFakeStore(),
      settings: createFakeSettings({ mode: 'hardlink', fileMode: null }),
      triggerSweep,
    });

    const res = await fetch(`${base}/download-imports/sweep`, { method: 'POST' });

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ jobId: 'download-import' });
    expect(triggerSweep).toHaveBeenCalledOnce();
  });

  it('returns the effective settings', async () => {
    const base = await mount({
      store: createFakeStore(),
      settings: createFakeSettings({ mode: 'move', fileMode: '640' }),
      triggerSweep: async () => 'job-1',
    });

    const res = await fetch(`${base}/download-imports/settings`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mode: 'move', fileMode: '640' });
  });

  it('updates settings partially — omitted fields keep their stored value', async () => {
    const settings = createFakeSettings({ mode: 'hardlink', fileMode: null });
    const base = await mount({
      store: createFakeStore(),
      settings,
      triggerSweep: async () => 'job-1',
    });

    const modeOnly = await fetch(`${base}/download-imports/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'move' }),
    });
    expect(modeOnly.status).toBe(200);
    expect(await modeOnly.json()).toEqual({ mode: 'move', fileMode: null });

    const fileModeOnly = await fetch(`${base}/download-imports/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileMode: '640' }),
    });
    expect(fileModeOnly.status).toBe(200);
    expect(await fileModeOnly.json()).toEqual({ mode: 'move', fileMode: '640' });

    // A null file mode clears it; the mode is untouched.
    const cleared = await fetch(`${base}/download-imports/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileMode: null }),
    });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toEqual({ mode: 'move', fileMode: null });

    // An empty body changes nothing.
    const untouched = await fetch(`${base}/download-imports/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(untouched.status).toBe(200);
    expect(await untouched.json()).toEqual({ mode: 'move', fileMode: null });
  });

  it('rejects invalid settings bodies with 400', async () => {
    const base = await mount({
      store: createFakeStore(),
      settings: createFakeSettings({ mode: 'hardlink', fileMode: null }),
      triggerSweep: async () => 'job-1',
    });

    const badMode = await fetch(`${base}/download-imports/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'copy' }),
    });
    expect(badMode.status).toBe(400);
    expect(await badMode.json()).toEqual({ error: 'invalid_request' });

    const badFileMode = await fetch(`${base}/download-imports/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileMode: '999' }),
    });
    expect(badFileMode.status).toBe(400);
    expect(await badFileMode.json()).toEqual({ error: 'invalid_request' });
  });

  it('retries a failed import and answers with the updated row', async () => {
    const retryImport = vi.fn(
      async (): Promise<DownloadImportRetryResult> => ({
        kind: 'retried',
        row: seedRow({
          id: ROW_ID,
          torrentId: 'hash-1',
          status: 'imported',
          reason: null,
          filesImported: 1,
        }),
      }),
    );
    const base = await mount({
      store: createFakeStore([
        seedRow({
          id: ROW_ID,
          torrentId: 'hash-1',
          status: 'failed',
          reason: 'target_conflict',
          filesImported: 0,
        }),
      ]),
      settings: createFakeSettings({ mode: 'hardlink', fileMode: null }),
      triggerSweep: async () => 'job-1',
      retryImport,
    });

    const res = await fetch(`${base}/download-imports/${ROW_ID}/retry`, { method: 'POST' });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: ROW_ID,
      status: 'imported',
      reason: null,
      filesImported: 1,
    });
    expect(retryImport).toHaveBeenCalledWith(
      expect.objectContaining({ id: ROW_ID, status: 'failed' }),
    );
  });

  it('rejects a non-uuid retry id with 400', async () => {
    const base = await mount({
      store: createFakeStore(),
      settings: createFakeSettings({ mode: 'hardlink', fileMode: null }),
      triggerSweep: async () => 'job-1',
    });

    const res = await fetch(`${base}/download-imports/not-a-uuid/retry`, { method: 'POST' });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_request' });
  });

  it('answers 404 for an unknown retry row', async () => {
    const base = await mount({
      store: createFakeStore(),
      settings: createFakeSettings({ mode: 'hardlink', fileMode: null }),
      triggerSweep: async () => 'job-1',
    });

    const res = await fetch(`${base}/download-imports/${ROW_ID}/retry`, { method: 'POST' });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('answers 409 for a row that is not failed', async () => {
    const retryImport = vi.fn(
      async (): Promise<DownloadImportRetryResult> => ({ kind: 'retried', row: null }),
    );
    const base = await mount({
      store: createFakeStore([seedRow({ id: ROW_ID, status: 'imported' })]),
      settings: createFakeSettings({ mode: 'hardlink', fileMode: null }),
      triggerSweep: async () => 'job-1',
      retryImport,
    });

    const res = await fetch(`${base}/download-imports/${ROW_ID}/retry`, { method: 'POST' });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'not_retryable' });
    expect(retryImport).not.toHaveBeenCalled();
  });

  it('answers 409 torrent_gone when the torrent left the client', async () => {
    const base = await mount({
      store: createFakeStore([seedRow({ id: ROW_ID, status: 'failed', reason: 'io_error' })]),
      settings: createFakeSettings({ mode: 'hardlink', fileMode: null }),
      triggerSweep: async () => 'job-1',
      retryImport: async () => ({ kind: 'torrent_gone' }),
    });

    const res = await fetch(`${base}/download-imports/${ROW_ID}/retry`, { method: 'POST' });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'torrent_gone' });
  });

  it.each([
    { kind: 'not_completed', error: 'not_completed' },
    { kind: 'busy', error: 'import_running' },
  ] as const)('answers 409 $error when the retry cannot run yet', async ({ kind, error }) => {
    const base = await mount({
      store: createFakeStore([seedRow({ id: ROW_ID, status: 'failed', reason: 'io_error' })]),
      settings: createFakeSettings({ mode: 'hardlink', fileMode: null }),
      triggerSweep: async () => 'job-1',
      retryImport: async () => ({ kind }),
    });

    const res = await fetch(`${base}/download-imports/${ROW_ID}/retry`, { method: 'POST' });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error });
  });

  it('answers 502 when the download client cannot serve the retry', async () => {
    const base = await mount({
      store: createFakeStore([seedRow({ id: ROW_ID, status: 'failed', reason: 'io_error' })]),
      settings: createFakeSettings({ mode: 'hardlink', fileMode: null }),
      triggerSweep: async () => 'job-1',
      retryImport: async () => ({ kind: 'client_error' }),
    });

    const res = await fetch(`${base}/download-imports/${ROW_ID}/retry`, { method: 'POST' });

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'download_client_unavailable' });
  });

  it('answers 404 when the row vanished under the retry', async () => {
    const base = await mount({
      store: createFakeStore([seedRow({ id: ROW_ID, status: 'failed', reason: 'io_error' })]),
      settings: createFakeSettings({ mode: 'hardlink', fileMode: null }),
      triggerSweep: async () => 'job-1',
      retryImport: async () => ({ kind: 'retried', row: null }),
    });

    const res = await fetch(`${base}/download-imports/${ROW_ID}/retry`, { method: 'POST' });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
});

describe('createDownloadImportTrigger', () => {
  it('enqueues the sweep job under the fixed dedupe id', async () => {
    const enqueueJob = vi.fn(async () => 'download-import');
    const trigger = createDownloadImportTrigger(enqueueJob);

    const jobId = await trigger();

    expect(jobId).toBe('download-import');
    expect(enqueueJob).toHaveBeenCalledWith(JOB_NAMES.downloadImport, {}, {
      jobId: 'download-import',
      removeOnComplete: true,
      removeOnFail: true,
    });
  });
});