import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  attachJobFailureLogging,
  describeJobFailure,
  type JobFailureJob,
} from './job-failure.js';

/** Mirrors the repo's domain-error shape: static code, message = code. */
class CodedError extends Error {
  constructor(
    readonly code: string,
    name = 'DownloadClientError',
  ) {
    super(code);
    this.name = name;
  }
}

const JOB = {
  name: 'download.import',
  id: 'job-42',
  attemptsMade: 2,
  opts: { attempts: 3 },
} satisfies JobFailureJob;

describe('describeJobFailure', () => {
  it('reports job identity and attempt counters', () => {
    expect(describeJobFailure(JOB, new Error('boom'))).toEqual({
      jobName: 'download.import',
      jobId: 'job-42',
      attempt: 2,
      maxAttempts: 3,
      errorName: 'Error',
    });
  });

  it('extracts static error codes from domain errors', () => {
    expect(describeJobFailure(undefined, new CodedError('no_root_folder'))).toEqual({
      errorName: 'DownloadClientError',
      errorCode: 'no_root_folder',
    });
  });

  it('drops codes that could carry values (URLs, spaces)', () => {
    const urlCode = Object.assign(new Error('request failed'), {
      code: 'postgres://user:s3cret@db:5432/mediarr',
    });
    expect(describeJobFailure(JOB, urlCode)).not.toHaveProperty('errorCode');
    const spacedCode = Object.assign(new Error('request failed'), { code: 'two words' });
    expect(describeJobFailure(undefined, spacedCode)).not.toHaveProperty('errorCode');
  });

  it('finds the code on the cause of a wrapped error', () => {
    // Drizzle's shape: `name` never set, driver error on `cause`, and the
    // query text with its parameters in the message.
    class DrizzleQueryError extends Error {}
    const wrapped = new DrizzleQueryError('Failed query: select $1\nparams: s3cret', {
      cause: Object.assign(new Error('duplicate key'), { code: '23505' }),
    });
    expect(describeJobFailure(undefined, wrapped)).toEqual({
      errorName: 'DrizzleQueryError',
      errorCode: '23505',
    });
  });

  it('prefers the outer code and drops unsafe codes on causes', () => {
    const cause = Object.assign(new Error('inner'), { code: 'inner_code' });
    const outer = Object.assign(new Error('outer', { cause }), { code: 'outer_code' });
    expect(describeJobFailure(undefined, outer)).toMatchObject({ errorCode: 'outer_code' });

    const unsafe = Object.assign(new Error('inner'), { code: 'redis://:s3cret@redis' });
    expect(describeJobFailure(undefined, new Error('outer', { cause: unsafe }))).toEqual({
      errorName: 'Error',
    });
  });

  it('terminates on circular cause chains', () => {
    const error = new Error('loop');
    error.cause = error;
    expect(describeJobFailure(undefined, error)).toEqual({ errorName: 'Error' });
  });

  it.each([
    ['Failed to add repeatable job for next iteration: s3cret', 'reschedule_failed'],
    ['could not renew lock for job s3cret', 'lock_renewal_failed'],
    ['Missing lock for job s3cret. moveToFinished', 'job_lock_missing'],
    ['Lock mismatch for job s3cret. Cmd moveToFinished from active', 'job_lock_mismatch'],
    ['Missing key for job s3cret. moveToFinished', 'job_missing'],
    ['job stalled more than allowable limit', 'job_stalled'],
    ['job started more than allowable limit', 'job_started_too_often'],
  ])('maps the BullMQ message "%s" to a constant reason', (message, reason) => {
    const fields = describeJobFailure(undefined, new Error(message));
    expect(fields).toEqual({ errorName: 'Error', errorReason: reason });
  });

  it('keeps the integer codes of BullMQ script errors', () => {
    const error = Object.assign(new Error('Missing lock for job 1. moveToFinished'), { code: -2 });
    expect(describeJobFailure(undefined, error)).toEqual({
      errorName: 'Error',
      errorCode: -2,
      errorReason: 'job_lock_missing',
    });
  });

  it('logs only the leading token of a Redis error reply', () => {
    const reply = new Error('WRONGPASS invalid username-password pair s3cret');
    reply.name = 'ReplyError';
    expect(describeJobFailure(undefined, reply)).toEqual({
      errorName: 'ReplyError',
      errorCode: 'WRONGPASS',
    });
  });

  it('never logs raw error messages', () => {
    const err = new Error('connect ECONNREFUSED postgres://user:s3cret@db:5432/mediarr');
    const logged = JSON.stringify(describeJobFailure(JOB, err));
    expect(logged).not.toContain('s3cret');
    expect(logged).not.toContain('postgres://');
    expect(logged).not.toContain('ECONNREFUSED');
  });

  it('handles missing jobs and non-Error throws', () => {
    expect(describeJobFailure(undefined, undefined)).toEqual({});
    expect(describeJobFailure({ name: 'module.sync' }, 'plain string')).toEqual({
      jobName: 'module.sync',
      errorType: 'string',
    });
  });
});

describe('attachJobFailureLogging', () => {
  it('logs failed jobs and worker errors through the logger', () => {
    const emitter = new EventEmitter();
    const logger = { error: vi.fn() };
    attachJobFailureLogging(emitter, logger);

    emitter.emit('failed', JOB, new CodedError('no_root_folder'));
    emitter.emit('error', new Error('Connection is closed.'));

    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        jobName: 'download.import',
        jobId: 'job-42',
        errorCode: 'no_root_folder',
      }),
      'Background job failed',
    );
    expect(logger.error).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ errorName: 'Error' }),
      'Queue worker error',
    );
  });
});