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