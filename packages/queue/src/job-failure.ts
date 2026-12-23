/**
 * Queue worker failure logging (issue #288).
 *
 * BullMQ only emits `failed`/`error` events; with no listener attached a
 * failed job leaves no trace, and scheduled jobs are removed from Redis on
 * failure (`removeOnFail`), so the log is the only record. Logged fields are
 * deliberately conservative: job identity plus a static error code and reason
 * when they exist. Raw error messages are never logged — env-derived values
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

/** Bounds the `cause` walk; also what stops a circular chain. */
const MAX_CAUSE_DEPTH = 5;

/** The leading token of a Redis error reply ('WRONGPASS', 'READONLY', …). */
const REDIS_REPLY_CODE = /^[A-Z]{2,32}(?= )/;

/**
 * BullMQ raises plain `Error`s that only their message tells apart. Known
 * message prefixes select a constant reason; the message itself (which embeds
 * job ids and nested error text) is never logged.
 */
const BULLMQ_REASONS: ReadonlyArray<readonly [prefix: string, reason: string]> = [
  ['Failed to add repeatable job for next iteration', 'reschedule_failed'],
  ['could not renew lock for job', 'lock_renewal_failed'],
  ['Missing lock for job', 'job_lock_missing'],
  ['Lock mismatch for job', 'job_lock_mismatch'],
  ['Missing key for job', 'job_missing'],
  ['job stalled more than allowable limit', 'job_stalled'],
  ['job started more than allowable limit', 'job_started_too_often'],
];

/** Subclasses that never set `name` (DrizzleQueryError) report 'Error'. */
function errorName(error: Error): string {
  return error.name === 'Error' ? error.constructor.name : error.name;
}

function staticErrorCode(error: Error): string | number | undefined {
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && STATIC_ERROR_CODE.test(code)) return code;
  // BullMQ's script errors carry negative integer codes.
  if (typeof code === 'number' && Number.isInteger(code)) return code;
  if (error.name === 'ReplyError') return REDIS_REPLY_CODE.exec(error.message)?.[0];
  return undefined;
}

/**
 * The first static code along the `cause` chain: Drizzle wraps every failed
 * query, and fetch every network failure, in an error without a code.
 */
function findErrorCode(error: Error): string | number | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth += 1) {
    const code = staticErrorCode(current);
    if (code !== undefined) return code;
    current = current.cause;
  }
  return undefined;
}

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
    fields.errorName = errorName(error);
    const code = findErrorCode(error);
    if (code !== undefined) fields.errorCode = code;
    const reason = BULLMQ_REASONS.find(([prefix]) => error.message.startsWith(prefix))?.[1];
    if (reason !== undefined) fields.errorReason = reason;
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