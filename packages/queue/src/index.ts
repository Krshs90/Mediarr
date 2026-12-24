import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';

export * from './connection.js';
export * from './job-failure.js';

export const MEDIARR_QUEUE_NAME = 'mediarr';

export const JOB_NAMES = {
  moduleSync: 'module.sync',
  libraryScan: 'library.scan',
  mediaServerHealth: 'media-server.health',
  indexerHealth: 'indexer.health',
  downloadClientHealth: 'download-client.health',
  downloadImport: 'download.import',
  tvWantedSearch: 'tv.wanted-search',
  tvImport: 'tv.import',
  tvMetadataRefresh: 'tv.metadata-refresh',
  tvRegrade: 'tv.regrade',
  movieWantedSearch: 'movie.wanted-search',
  movieImport: 'movie.import',
  movieMetadataRefresh: 'movie.metadata-refresh',
  movieRegrade: 'movie.regrade',
  musicImport: 'music.import',
  musicRegrade: 'music.regrade',
  musicWantedSearch: 'music.wanted-search',
  booksImport: 'books.import',
  booksRegrade: 'books.regrade',
  booksWantedSearch: 'books.wanted-search',
} as const;
export type JobName = (typeof JOB_NAMES)[keyof typeof JOB_NAMES];

export type JobHandler = (job: Job) => Promise<void>;

export function createQueue(connection: ConnectionOptions) {
  return new Queue(MEDIARR_QUEUE_NAME, { connection });
}

export function createWorker(
  connection: ConnectionOptions,
  handlers: Partial<Record<JobName, JobHandler>>,
  concurrency = 2,
) {
  return new Worker(
    MEDIARR_QUEUE_NAME,
    async (job) => {
      const handler = handlers[job.name as JobName];
      if (!handler) {
        throw new Error(`No handler registered for job "${job.name}"`);
      }
      await handler(job);
    },
    // BullMQ workers require blocking-connection semantics.
    { connection: { ...connection, maxRetriesPerRequest: null }, concurrency },
  );
}