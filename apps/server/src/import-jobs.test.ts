import { describe, expect, it, vi } from 'vitest';
import { JOB_NAMES } from '@mediarr/queue';
import {
  type ModuleImportEnqueue,
  enqueueModuleImports,
  runModuleImport,
} from './import-jobs.js';
import { createImportLock } from './download-import/lock.js';

/**
 * Issue #289 wiring tests. The job-id literals below are the wire contract:
 * the four *-import/routes.test.ts trigger tests pin the same literals on
 * the manual-trigger side, so a divergence between the two enqueue paths —
 * the race that duplicated find-then-create rows — fails both suites.
 */
describe('enqueueModuleImports', () => {
  it('enqueues every module import under its fixed dedupe id with removal policies', async () => {
    const enqueue = vi.fn<ModuleImportEnqueue>(async () => 'job-1');
    const logger = { info: vi.fn(), warn: vi.fn() };

    await enqueueModuleImports(enqueue, logger);

    expect(enqueue.mock.calls).toEqual([
      [JOB_NAMES.tvImport, {}, { jobId: 'tv-import', removeOnComplete: true, removeOnFail: true }],
      [
        JOB_NAMES.movieImport,
        {},
        { jobId: 'movie-import', removeOnComplete: true, removeOnFail: true },
      ],
      [
        JOB_NAMES.musicImport,
        {},
        { jobId: 'music-import', removeOnComplete: true, removeOnFail: true },
      ],
      [
        JOB_NAMES.booksImport,
        {},
        { jobId: 'books-import', removeOnComplete: true, removeOnFail: true },
      ],
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns and continues when one enqueue fails', async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const enqueue = vi.fn<ModuleImportEnqueue>(async (jobName) => {
      if (jobName === JOB_NAMES.movieImport) {
        throw new Error('redis down');
      }
      return 'job-1';
    });

    await expect(enqueueModuleImports(enqueue, logger)).resolves.toBeUndefined();

    expect(enqueue).toHaveBeenCalledTimes(4);
    expect(logger.warn).toHaveBeenCalledWith(
      { jobName: JOB_NAMES.movieImport },
      'Module import enqueue after sync failed',
    );
  });
});

describe('runModuleImport', () => {
  it('runs the pass and frees the lock when done', async () => {
    const lock = createImportLock();
    const logger = { info: vi.fn(), warn: vi.fn() };
    let ran = 0;

    await runModuleImport(lock, logger, 'TV', async () => {
      ran += 1;
    });

    expect(ran).toBe(1);
    expect(logger.info).not.toHaveBeenCalled();
    expect(lock.tryAcquire()).not.toBeNull();
  });

  it('skips a second concurrent run of the same module and says why', async () => {
    const lock = createImportLock();
    const logger = { info: vi.fn(), warn: vi.fn() };
    let calls = 0;
    let running = 0;
    let maxRunning = 0;
    const pass = async () => {
      calls += 1;
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      running -= 1;
    };

    await Promise.all([
      runModuleImport(lock, logger, 'TV', pass),
      runModuleImport(lock, logger, 'TV', pass),
    ]);

    expect(calls).toBe(1);
    expect(maxRunning).toBe(1);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      'TV import skipped: a previous run is still in progress',
    );
    // The finished run's lock is free again.
    expect(lock.tryAcquire()).not.toBeNull();
  });

  it('frees the lock even when the pass throws', async () => {
    const lock = createImportLock();
    const logger = { info: vi.fn(), warn: vi.fn() };

    await expect(
      runModuleImport(lock, logger, 'TV', async () => {
        throw new Error('db down');
      }),
    ).rejects.toThrow('db down');

    expect(lock.tryAcquire()).not.toBeNull();
  });
});