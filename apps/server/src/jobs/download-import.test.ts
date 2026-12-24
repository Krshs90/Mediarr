import { describe, expect, it, vi } from 'vitest';
import type { DownloadImportDeps } from '../download-import/pipeline.js';
import { createDownloadImportSweep } from './download-import.js';

/** Deps whose first read blocks until released — enough to hold a sweep open. */
function blockingDeps() {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const deps = {
    settingsStore: {
      async getSettings() {
        await gate;
        return { mode: 'hardlink', fileMode: null };
      },
    },
    namingFormats: {
      tv: async () => null,
      movies: async () => null,
      music: async () => null,
      books: async () => null,
    },
    rootFolderStore: { list: async () => [] },
    clientService: { list: async () => [] },
    importStore: { pendingScans: async () => [] },
  } as unknown as DownloadImportDeps;
  return { deps, release };
}

describe('createDownloadImportSweep', () => {
  const logger = { warn: vi.fn(), error: vi.fn() };

  it('skips a sweep while another is running, then runs again', async () => {
    const { deps, release } = blockingDeps();
    const sweep = createDownloadImportSweep(deps, logger);

    const first = sweep();
    expect(await sweep()).toBeNull();
    release();
    expect(await first).toMatchObject({ clients: 0 });
    expect(await sweep()).toMatchObject({ clients: 0 });
  });

  it('is not left blocked by a sweep that failed', async () => {
    const { deps, release } = blockingDeps();
    release();
    deps.rootFolderStore.list = async () => {
      throw new Error('database down');
    };
    const sweep = createDownloadImportSweep(deps, logger);

    await expect(sweep()).rejects.toThrow('database down');
    await expect(sweep()).rejects.toThrow('database down');
  });
});
