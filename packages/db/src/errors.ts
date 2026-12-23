/**
 * A persisted value that fails validation on read: data corruption, not user
 * error. `code` is a static token naming what is broken — job-failure logging
 * (#288) records codes but never messages, so without one a job that dies on
 * a corrupt row or setting logs no reason at all.
 */
export class StoredDataError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'StoredDataError';
  }
}
