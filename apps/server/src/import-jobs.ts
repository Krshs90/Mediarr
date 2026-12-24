import { JOB_NAMES, type JobName } from '@mediarr/queue';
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
 *
 * An import lists its items once, at the start, so a request that arrives
 * while one is running must not simply collapse into it: the running import
 * never sees the rows the later sync wrote. BullMQ's `keepLastIfActive`
 * deduplication covers both cases — a request collapses into a job that is
 * still waiting, and one that meets an active job queues a single follow-up
 * for when that job finishes. A plain `jobId` cannot do this: it swallows
 * the add for as long as the job exists, active included.
 *
 * Finished and failed jobs are removed, the same ephemeral posture every
 * scheduler and manual trigger uses; completed import jobs used to stay in
 * Redis forever, four per sync.
 */

export const TV_IMPORT_DEDUPE_ID = 'tv-import';
export const MOVIE_IMPORT_DEDUPE_ID = 'movie-import';
export const MUSIC_IMPORT_DEDUPE_ID = 'music-import';
export const BOOKS_IMPORT_DEDUPE_ID = 'books-import';

/** The four module-import jobs, in post-sync chain order. */
export const MODULE_IMPORT_ENQUEUES = [
  { jobName: JOB_NAMES.tvImport, dedupeId: TV_IMPORT_DEDUPE_ID },
  { jobName: JOB_NAMES.movieImport, dedupeId: MOVIE_IMPORT_DEDUPE_ID },
  { jobName: JOB_NAMES.musicImport, dedupeId: MUSIC_IMPORT_DEDUPE_ID },
  { jobName: JOB_NAMES.booksImport, dedupeId: BOOKS_IMPORT_DEDUPE_ID },
] as const;

/** The BullMQ options every module import is enqueued with. */
export interface ModuleImportJobOptions {
  deduplication: { id: string; keepLastIfActive: boolean };
  removeOnComplete: boolean;
  removeOnFail: boolean;
}

/** Shared by the manual triggers and the post-sync chain, so they cannot diverge. */
export function moduleImportJobOptions(dedupeId: string): ModuleImportJobOptions {
  return {
    deduplication: { id: dedupeId, keepLastIfActive: true },
    removeOnComplete: true,
    removeOnFail: true,
  };
}

/** The enqueue shape the chain needs; the server's queue adapter satisfies it. */
export type ModuleImportEnqueue = (
  jobName: JobName,
  data: unknown,
  opts: ModuleImportJobOptions,
) => Promise<unknown>;

/**
 * Chains the four library-import jobs after a sync, with the same options
 * the manual triggers use. A failed enqueue is warned and skipped, never
 * fatal: the next sync chains again.
 */
export async function enqueueModuleImports(
  enqueue: ModuleImportEnqueue,
  logger: Pick<Logger, 'warn'>,
): Promise<void> {
  for (const { jobName, dedupeId } of MODULE_IMPORT_ENQUEUES) {
    try {
      await enqueue(jobName, {}, moduleImportJobOptions(dedupeId));
    } catch {
      logger.warn({ jobName }, 'Module import enqueue after sync failed');
    }
  }
}

/** One module's in-process import state; create one per module. */
export interface ModuleImportGuard {
  running: boolean;
  /** A request arrived mid-run; the running import owes it another pass. */
  rerunRequested: boolean;
}

export function createModuleImportGuard(): ModuleImportGuard {
  return { running: false, rerunRequested: false };
}

/**
 * Runs one module-import attribution pass, never two at once. The queue's
 * deduplication already keeps a module's jobs apart; this guards what it
 * cannot see (a stalled job handed out again while its first run is still
 * going, a job queued by an older version). An overlapping call does not
 * race the first's find-then-create rows and is not dropped either: the
 * running import does one more pass for it, however many calls arrive.
 *
 * A pass that fails with a rerun owed is retried by that rerun; the last
 * pass decides whether the job fails.
 */
export async function runModuleImport(
  guard: ModuleImportGuard,
  logger: Pick<Logger, 'info' | 'warn'>,
  label: string,
  run: () => Promise<void>,
): Promise<void> {
  if (guard.running) {
    guard.rerunRequested = true;
    logger.info(`${label} import already running: it will run once more when it finishes`);
    return;
  }
  guard.running = true;
  try {
    do {
      guard.rerunRequested = false;
      try {
        await run();
      } catch (error) {
        // rerunRequested can flip while run() is awaited.
        if (!guard.rerunRequested) {
          throw error;
        }
        logger.warn(`${label} import pass failed: running the requested follow-up`);
      }
    } while (guard.rerunRequested);
  } finally {
    guard.running = false;
  }
}
