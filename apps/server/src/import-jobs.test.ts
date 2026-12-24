import { describe, expect, it, vi } from 'vitest';
import { JOB_NAMES } from '@mediarr/queue';
import {
  type ModuleImportEnqueue,
  createModuleImportGuard,
  enqueueModuleImports,
  runModuleImport,
} from './import-jobs.js';

/**
 * Issue #289 wiring tests. The dedupe literals below are the wire contract:
 * the four *-import/routes.test.ts trigger tests pin the same literals on
 * the manual-trigger side, so a divergence between the two enqueue paths —
 * the race that duplicated find-then-create rows — fails both suites.
 */
const importOptions = (id: string) => ({
  deduplication: { id, keepLastIfActive: true },
  removeOnComplete: true,
  removeOnFail: true,
});

/** A pass that stays open until the test settles it. */
function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const createLogger = () => ({ info: vi.fn(), warn: vi.fn() });

describe('enqueueModuleImports', () => {
  it('enqueues every module import under its dedupe id, keeping a follow-up for active jobs', async () => {
    const enqueue = vi.fn<ModuleImportEnqueue>(async () => 'job-1');
    const logger = createLogger();

    await enqueueModuleImports(enqueue, logger);

    expect(enqueue.mock.calls).toEqual([
      [JOB_NAMES.tvImport, {}, importOptions('tv-import')],
      [JOB_NAMES.movieImport, {}, importOptions('movie-import')],
      [JOB_NAMES.musicImport, {}, importOptions('music-import')],
      [JOB_NAMES.booksImport, {}, importOptions('books-import')],
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('never sets a jobId: BullMQ would drop the add while that job is active', async () => {
    const enqueue = vi.fn<ModuleImportEnqueue>(async () => 'job-1');

    await enqueueModuleImports(enqueue, createLogger());

    for (const [, , opts] of enqueue.mock.calls) {
      expect(opts).not.toHaveProperty('jobId');
    }
  });

  it('warns and continues when one enqueue fails', async () => {
    const logger = createLogger();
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
  it('runs a single pass when nothing overlaps, and can run again', async () => {
    const guard = createModuleImportGuard();
    const pass = vi.fn(async () => {});

    await runModuleImport(guard, createLogger(), 'TV', pass);
    expect(pass).toHaveBeenCalledTimes(1);

    await runModuleImport(guard, createLogger(), 'TV', pass);
    expect(pass).toHaveBeenCalledTimes(2);
  });

  it('turns any number of overlapping runs into one follow-up pass, never in parallel', async () => {
    const guard = createModuleImportGuard();
    const logger = createLogger();
    const first = deferred();
    let running = 0;
    let maxRunning = 0;
    const pass = vi.fn(async () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await (pass.mock.calls.length === 1 ? first.promise : Promise.resolve());
      running -= 1;
    });

    const active = runModuleImport(guard, logger, 'TV', pass);
    await runModuleImport(guard, logger, 'TV', pass);
    await runModuleImport(guard, logger, 'TV', pass);
    expect(pass).toHaveBeenCalledTimes(1);

    first.resolve();
    await active;

    expect(pass).toHaveBeenCalledTimes(2);
    expect(maxRunning).toBe(1);
    expect(logger.info).toHaveBeenCalledWith(
      'TV import already running: it will run once more when it finishes',
    );
  });

  it('still runs the follow-up when the first pass fails', async () => {
    const guard = createModuleImportGuard();
    const logger = createLogger();
    const first = deferred();
    const pass = vi.fn(async () => {});
    pass.mockImplementationOnce(() => first.promise);

    const active = runModuleImport(guard, logger, 'TV', pass);
    await runModuleImport(guard, logger, 'TV', pass);
    first.reject(new Error('db down'));

    await expect(active).resolves.toBeUndefined();
    expect(pass).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      'TV import pass failed: running the requested follow-up',
    );
  });

  it('fails the job and frees the guard when the last pass throws', async () => {
    const guard = createModuleImportGuard();
    const pass = vi.fn(async () => {});
    pass.mockRejectedValueOnce(new Error('db down'));

    await expect(runModuleImport(guard, createLogger(), 'TV', pass)).rejects.toThrow('db down');

    await runModuleImport(guard, createLogger(), 'TV', pass);
    expect(pass).toHaveBeenCalledTimes(2);
  });
});
