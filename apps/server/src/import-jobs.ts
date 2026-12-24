import { JOB_NAMES, type JobName } from '@mediarr/queue';
import type { ImportLock } from './download-import/lock.js';
import type { Logger } from './lib/logger.js';

/**
 * Module library-import job wiring (issue #289).
 *
 * The manual triggers (POST /api/v1/{tv,movies,music,books}/import) and the
 * post-sync chain used to disagree about job identity: triggers carried a
 * fixed dedupe id, the chain carried none. Two jobs for the same module
 * could then sit in the queue at once, and the worker (concurrency 2) ran
 * both import engines concurrently — each engine's find-then-create caches
 * only within its own run, so both inserted the same unmatched series,
 * artist, album, author, book or movie as separate rows. Those tables carry
 * no unique constraint on the identity columns on purpose (editions,
 * remakes and same-name entities are legitimate, and a unique index would
 * fail on installs that already hold duplicates), so the fix lives at the
 * wiring: one fixed dedupe id per module, shared by both enqueue paths.
 * BullMQ's addStandardJob returns the existing job while its id key still
 * exists, so a chained import collapses into a queued or running manual
 * one; the removal policies free the id again once the job finishes. The
 * per-module lock is the in-process guard for anything that still
 * overlaps — the second run skips instead of racing the first's rows.
 *
 * Finished and failed jobs are removed, the same ephemeral posture every
 * scheduler and manual trigger uses; completed import jobs used to stay in
 * Redis forever, four per sync.
 */

export const TV_IMPORT_JOB_ID = 'tv-import';
export const MOVIE_IMPORT_JOB_ID = 'movie-import';
export const MUSIC_IMPORT_JOB_ID = 'music-import';
export const BOOKS_IMPORT_JOB_ID = 'books-import';

/** The four module-import jobs, in post-sync chain order. */
export const MODULE_IMPORT_ENQUEUES = [
  { jobName: JOB_NAMES.tvImport, jobId: TV_IMPORT_JOB_ID },
  { jobName: JOB_NAMES.movieImport, jobId: MOVIE_IMPORT_JOB_ID },
  { jobName: JOB_NAMES.musicImport, jobId: MUSIC_IMPORT_JOB_ID },
  { jobName: JOB_NAMES.booksImport, jobId: BOOKS_IMPORT_JOB_ID },
] as const;

/** The enqueue shape the chain needs; the server's queue adapter satisfies it. */
export type ModuleImportEnqueue = (
  jobName: JobName,
  data: unknown,
  opts: { jobId: string; removeOnComplete: boolean; removeOnFail: boolean },
) => Promise<unknown>;

/**
 * Chains the four library-import jobs after a sync. Each add carries the
 * module's fixed dedupe id — the same one the manual trigger uses — and the
 * removal policies. A failed enqueue is warned and skipped, never fatal:
 * the next sync chains again.
 */
export async function enqueueModuleImports(
  enqueue: ModuleImportEnqueue,
  logger: Pick<Logger, 'warn'>,
): Promise<void> {
  for (const { jobName, jobId } of MODULE_IMPORT_ENQUEUES) {
    try {
      await enqueue(jobName, {}, { jobId, removeOnComplete: true, removeOnFail: true });
    } catch {
      logger.warn({ jobName }, 'Module import enqueue after sync failed');
    }
  }
}

/**
 * Runs one module-import attribution pass under the module's lock. A
 * second run of the same module skips instead of racing the first's
 * find-then-create rows into duplicates; the lock frees on completion,
 * including failure.
 */
export async function runModuleImport(
  lock: ImportLock,
  logger: Pick<Logger, 'info'>,
  label: string,
  run: () => Promise<void>,
): Promise<void> {
  const release = lock.tryAcquire();
  if (release === null) {
    logger.info(`${label} import skipped: a previous run is still in progress`);
    return;
  }
  try {
    await run();
  } finally {
    release();
  }
}