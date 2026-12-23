/**
 * Queue worker failure logging (issue #288).
 *
 * BullMQ only emits `failed`/`error` events; with no listener attached a
 * failed job leaves no trace, and scheduled jobs are removed from Redis on
 * failure (`removeOnFail`), so the log is the only record. Logged fields are
 * deliberately conservative: job identity plus a static error code when one
 * exists. Raw error messages are never logged — env-derived values
 * (connection strings, credentials) can flow into them, the same reason the
 * server's startup catch avoids logging error objects.
 */

/** The subset of a BullMQ `Job` read when logging a failure. */
export interface JobFailureJob {
  name?: string;
  id?: string;
  attemptsMade?: number;
  opts?: { attempts?: number };
}

/** The subset of a pino logger needed here; pino instances satisfy it. */
export interface JobFailureLogger {
  error(fields: Record<string, unknown>, message: string): void;
}

/** The subset of a BullMQ `Worker` needed here; real workers satisfy it. */
export interface JobFailureEventSink {
  on(event: 'failed', listener: (job: JobFailureJob | undefined, error: unknown) => void): unknown;
  on(event: 'error', listener: (error: unknown) => void): unknown;
}

/**
 * Node/POSIX-style or domain error codes ('ENOENT', 'no_root_folder',
 * '23505'). Strings that could carry values — URLs, messages with spaces —
 * never match.
 */
const STATIC_ERROR_CODE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/** Structured, secret-safe fields describing a failed job (issue #288). */
export function describeJobFailure(
  job: JobFailureJob | undefined,
  error: unknown,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (job?.name !== undefined) fields.jobName = job.name;
  if (job?.id !== undefined) fields.jobId = job.id;
  if (job?.attemptsMade !== undefined) fields.attempt = job.attemptsMade;
  if (job?.opts?.attempts !== undefined) fields.maxAttempts = job.opts.attempts;
  if (error instanceof Error) {
    fields.errorName = error.name;
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && STATIC_ERROR_CODE.test(code)) {
      fields.errorCode = code;
    }
  } else if (error !== undefined && error !== null) {
    // Handlers can throw non-Error values; record the type so the failure is
    // never silent.
    fields.errorType = typeof error;
  }
  return fields;
}

/** Attaches `failed`/`error` logging to a worker (issue #288). */
export function attachJobFailureLogging(
  worker: JobFailureEventSink,
  logger: JobFailureLogger,
): void {
  worker.on('failed', (job, error) => {
    logger.error(describeJobFailure(job, error), 'Background job failed');
  });
  worker.on('error', (error) => {
    logger.error(describeJobFailure(undefined, error), 'Queue worker error');
  });
}