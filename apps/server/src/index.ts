import { createDb, runMigrations } from '@mediarr/db';
import { connectionOptionsFromUrl, createQueue, createWorker, JOB_NAMES } from '@mediarr/queue';
import {
  createTmdbClient,
  createTvImportStore,
  createTvModule,
  createTvRegradeStore,
  createTvRefreshStore,
  runTvImport,
  runTvRegrade,
} from '@mediarr/module-tv';
import {
  createMovieImportStore,
  createMovieRegradeStore,
  createMovieRefreshStore,
  createMoviesModule,
  createTmdbMovieClient,
  runMovieImport,
  runMovieRegrade,
} from '@mediarr/module-movies';
import {
  createMusicImportStore,
  createMusicModule,
  createMusicRegradeStore,
  runMusicImport,
  runMusicRegrade,
} from '@mediarr/module-music';
import {
  createBookRegradeStore,
  createBooksImportStore,
  createBooksModule,
  runBookRegrade,
  runBooksImport,
} from '@mediarr/module-books';
import type { ModuleContext } from '@mediarr/module-api';
import { loadConfig } from './config.js';
import { createLogger } from './lib/logger.js';
import { createRedisClient } from './lib/redis.js';
import { createRedisSessionStore } from './auth/sessions.js';
import {
  bootstrapAdminUser,
  bootstrapDefaultQualityProfile,
} from './db/bootstrap.js';
import { createModuleRegistry } from './modules/registry.js';
import { createQualityProfileStore } from './quality-profiles/store.js';
import {
  BOOKS_MODULE,
  MOVIES_MODULE,
  MUSIC_MODULE,
  TV_MODULE,
} from './quality-profiles/modules.js';
import { createFilenameAttributionStore } from './filename-attribution/store.js';
import { createApp } from './app.js';
import {
  MEDIA_SERVER_HEALTH_INTERVAL_MS,
  runMediaServerHealthCheck,
} from './jobs/media-server-health.js';
import {
  INDEXER_HEALTH_INTERVAL_MS,
  runIndexerHealthCheck,
} from './jobs/indexer-health.js';
import {
  DOWNLOAD_CLIENT_HEALTH_INTERVAL_MS,
  runDownloadClientHealthCheck,
} from './jobs/download-client-health.js';
import { LIBRARY_SYNC_INTERVAL_MS, runLibrarySync } from './jobs/library-sync.js';
import {
  DOWNLOAD_IMPORT_INTERVAL_MS,
  runDownloadImportSweep,
} from './jobs/download-import.js';
import type { DownloadImportDeps } from './download-import/pipeline.js';
import { createDownloadImportStore } from './download-import/store.js';
import { createDownloadImportSettingsStore } from './download-import/settings.js';
import { createFsOps } from './download-import/fsops.js';
import { createDownloadClientStore } from './download-clients/store.js';
import { createDownloadClientService } from './download-clients/service.js';
import { createDownloadDefaultsStore } from './download-clients/settings.js';
import { createRootFolderStore } from './root-folders/store.js';
import { createEpisodeNamingStore } from './episode-naming/store.js';
import { createMovieNamingStore } from './movie-naming/store.js';
import { createMusicNamingStore } from './music-naming/store.js';
import { createBookNamingStore } from './book-naming/store.js';
import { runMovieMetadataRefreshJob } from './jobs/movie-metadata-refresh.js';
import {
  TV_METADATA_REFRESH_INTERVAL_MS,
  runTvMetadataRefreshJob,
} from './jobs/tv-metadata-refresh.js';
import { createLibraryStore } from './libraries/store.js';
import type { LibrarySyncDeps } from './libraries/sync.js';
import { createMediaServerStore } from './media-servers/store.js';
import { createMediaServerService } from './media-servers/service.js';
import { createIndexerStore } from './indexers/store.js';
import { createIndexerSearchService } from './indexers/search.js';
import { createIndexerService } from './indexers/service.js';
import { SERVER_VERSION } from './version.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);
  logger.info({ version: SERVER_VERSION, env: config.nodeEnv }, 'Starting Mediarr server');

  const db = createDb(config.databaseUrl);
  await runMigrations(db);
  logger.info('Database migrations applied');

  const redis = createRedisClient(config.redisUrl);
  await redis.ping();
  logger.info('Redis connection established');

  await bootstrapAdminUser(db, config, logger);
  // Each module seeds its own default "Any" profile as an is_default row of
  // the shared quality_profiles table (#205; management was #109/#37/#41/#45).
  // The rows are module-scoped, so all four seeds run unconditionally.
  for (const definition of [TV_MODULE, MOVIES_MODULE, MUSIC_MODULE, BOOKS_MODULE]) {
    await bootstrapDefaultQualityProfile(
      createQualityProfileStore(db, definition.moduleId),
      logger,
      definition.allQualities(),
    );
  }

  const connection = connectionOptionsFromUrl(config.redisUrl);
  const queue = createQueue(connection);
  const mediaServerStore = createMediaServerStore(db);
  const mediaServerHealthService = createMediaServerService({
    store: mediaServerStore,
    credentialKey: config.credentialKey,
  });
  const librarySyncDeps: LibrarySyncDeps = {
    libraryStore: createLibraryStore(db),
    mediaServerStore,
    credentialKey: config.credentialKey,
  };
  // One provider instance for the worker's refresh job; the module builds
  // its own for the metadata routes (the client is stateless).
  const tmdbProvider = config.tmdbApiKey ? createTmdbClient({ apiKey: config.tmdbApiKey }) : null;
  // Same posture for the movie metadata-refresh job (#36); the movies module
  // builds its own client for its metadata routes.
  const movieTmdbProvider = config.tmdbApiKey
    ? createTmdbMovieClient({ apiKey: config.tmdbApiKey })
    : null;
  const filenameAttributionStore = createFilenameAttributionStore(db);
  // One indexer store backs both the health sweep (worker) and the module
  // search capability (ModuleContext below); the admin API builds its own
  // instances in app.ts.
  const indexerStore = createIndexerStore(db);
  const indexerHealthService = createIndexerService({
    store: indexerStore,
    credentialKey: config.credentialKey,
  });
  // Download import pipeline (issue #32): the worker-side half — the admin
  // API builds its own store/settings instances in app.ts.
  const episodeNamingStore = createEpisodeNamingStore(db);
  const movieNamingStore = createMovieNamingStore(db);
  const musicNamingStore = createMusicNamingStore(db);
  const bookNamingStore = createBookNamingStore(db);
  // One download-client service instance backs the import sweep and the
  // health sweep (#33); the admin API builds its own in app.ts.
  const downloadClientService = createDownloadClientService({
    store: createDownloadClientStore(db),
    credentialKey: config.credentialKey,
    defaultsStore: createDownloadDefaultsStore(db),
  });
  const downloadImportDeps: DownloadImportDeps = {
    clientService: downloadClientService,
    importStore: createDownloadImportStore(db),
    settingsStore: createDownloadImportSettingsStore(db),
    rootFolderStore: createRootFolderStore(db),
    namingFormats: {
      tv: () => episodeNamingStore.getFormat(),
      movies: () => movieNamingStore.getFormat(),
      music: () => musicNamingStore.getFormat(),
      books: () => bookNamingStore.getFormat(),
    },
    fsOps: createFsOps(),
    enqueueModuleSync: async () => {
      const job = await queue.add(JOB_NAMES.moduleSync, {});
      return String(job.id);
    },
  };
  const worker = createWorker(connection, {
    [JOB_NAMES.moduleSync]: async (job) => {
      const summary = await runLibrarySync(job.data, librarySyncDeps, logger);
      logger.info(summary, 'Module sync job completed');
    },
    [JOB_NAMES.mediaServerHealth]: async () => {
      const sweep = await runMediaServerHealthCheck(mediaServerHealthService, logger);
      logger.info(sweep, 'Media server health sweep completed');
    },
    [JOB_NAMES.indexerHealth]: async () => {
      const sweep = await runIndexerHealthCheck(indexerHealthService, logger);
      logger.info(sweep, 'Indexer health sweep completed');
    },
    [JOB_NAMES.downloadClientHealth]: async () => {
      const sweep = await runDownloadClientHealthCheck(downloadClientService, logger);
      logger.info(sweep, 'Download client health sweep completed');
    },
    [JOB_NAMES.downloadImport]: async () => {
      const summary = await runDownloadImportSweep(downloadImportDeps, logger);
      logger.info(summary, 'Download import sweep completed');
    },
    [JOB_NAMES.tvImport]: async () => {
      // The opt-in is read per run (issue #98): a settings change applies
      // to the next import without a restart.
      const filenameSeriesAttribution = await filenameAttributionStore.getEnabled();
      const summary = await runTvImport(createTvImportStore(db), {
        filenameSeriesAttribution,
      });
      logger.info(summary, 'TV import completed');
    },
    [JOB_NAMES.movieImport]: async () => {
      const summary = await runMovieImport(createMovieImportStore(db));
      logger.info(summary, 'Movie import completed');
    },
    [JOB_NAMES.musicImport]: async () => {
      const summary = await runMusicImport(createMusicImportStore(db));
      logger.info(summary, 'Music import completed');
    },
    [JOB_NAMES.booksImport]: async () => {
      const summary = await runBooksImport(createBooksImportStore(db));
      logger.info(summary, 'Books import completed');
    },
    [JOB_NAMES.movieMetadataRefresh]: async () => {
      const result = await runMovieMetadataRefreshJob(createMovieRefreshStore(db), movieTmdbProvider);
      if (result.status === 'refreshed') {
        logger.info(result.summary, 'Movie metadata refresh completed');
      } else {
        logger.warn('Movie metadata refresh skipped: provider not configured');
      }
    },
    [JOB_NAMES.tvRegrade]: async () => {
      const summary = await runTvRegrade(createTvRegradeStore(db));
      logger.info(summary, 'TV re-grade completed');
    },
    [JOB_NAMES.movieRegrade]: async () => {
      const summary = await runMovieRegrade(createMovieRegradeStore(db));
      logger.info(summary, 'Movie re-grade completed');
    },
    [JOB_NAMES.musicRegrade]: async () => {
      const summary = await runMusicRegrade(createMusicRegradeStore(db));
      logger.info(summary, 'Music re-grade completed');
    },
    [JOB_NAMES.booksRegrade]: async () => {
      const summary = await runBookRegrade(createBookRegradeStore(db));
      logger.info(summary, 'Books re-grade completed');
    },
    [JOB_NAMES.tvMetadataRefresh]: async () => {
      const result = await runTvMetadataRefreshJob(createTvRefreshStore(db), tmdbProvider);
      if (result.status === 'refreshed') {
        logger.info(result.summary, 'TV metadata refresh completed');
      } else {
        logger.warn('TV metadata refresh skipped: provider not configured');
      }
    },
  });
  // BullMQ 6 job schedulers are idempotent by id: restarting Mediarr updates
  // the existing schedule instead of stacking duplicates, and the scheduler
  // runs its first job right away — no separate boot-time sweep needed.
  await queue.upsertJobScheduler(
    JOB_NAMES.mediaServerHealth,
    { every: MEDIA_SERVER_HEALTH_INTERVAL_MS },
    {
      name: JOB_NAMES.mediaServerHealth,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Indexer health sweep (issue #79): same cadence and posture as the
  // media-server sweep; manual trigger: POST /indexers/:id/test.
  await queue.upsertJobScheduler(
    JOB_NAMES.indexerHealth,
    { every: INDEXER_HEALTH_INTERVAL_MS },
    {
      name: JOB_NAMES.indexerHealth,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Download-client health sweep (#33 — the sweep #30 deferred): same
  // cadence and posture; manual trigger: POST /download-clients/:id/test.
  await queue.upsertJobScheduler(
    JOB_NAMES.downloadClientHealth,
    { every: DOWNLOAD_CLIENT_HEALTH_INTERVAL_MS },
    {
      name: JOB_NAMES.downloadClientHealth,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Download import sweep (#32): checks every configured client for
  // completed torrents and places their files into the module root folders;
  // manual trigger: POST /download-imports/sweep.
  await queue.upsertJobScheduler(
    JOB_NAMES.downloadImport,
    { every: DOWNLOAD_IMPORT_INTERVAL_MS },
    {
      name: JOB_NAMES.downloadImport,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Daily full library sweep; manual triggers enqueue targeted jobs instead
  // (POST /libraries/:id/sync, POST /media-servers/:id/sync).
  await queue.upsertJobScheduler(
    JOB_NAMES.moduleSync,
    { every: LIBRARY_SYNC_INTERVAL_MS },
    {
      name: JOB_NAMES.moduleSync,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Daily future-episode metadata refresh (issue #103); only worth scheduling
  // when a provider is configured. Manual trigger: POST /tv/metadata/refresh.
  if (tmdbProvider !== null) {
    await queue.upsertJobScheduler(
      JOB_NAMES.tvMetadataRefresh,
      { every: TV_METADATA_REFRESH_INTERVAL_MS },
      {
        name: JOB_NAMES.tvMetadataRefresh,
        data: {},
        opts: { removeOnComplete: true, removeOnFail: true },
      },
    );
  }
  logger.info('Queue worker started');

  const registry = createModuleRegistry();
  registry.register(createTvModule({ tmdbApiKey: config.tmdbApiKey }));
  registry.register(createMoviesModule({ tmdbApiKey: config.tmdbApiKey }));
  // MusicBrainz is anonymous — no API key, so no config gating (#39); the
  // module builds its own client for its metadata routes.
  registry.register(createMusicModule());
  // OpenLibrary is anonymous — no API key, so no config gating (#43); the
  // module builds its own client for its metadata routes.
  registry.register(createBooksModule());

  const moduleCtx: ModuleContext = {
    db,
    logger: {
      info: (msg) => logger.info(msg),
      warn: (msg) => logger.warn(msg),
      error: (msg) => logger.error(msg),
    },
    enqueueJob: async (jobName, data) => {
      const job = await queue.add(jobName, data);
      return String(job.id);
    },
    // Indexer search fan-out for modules (issue #78): the in-process
    // equivalent of Prowlarr's app sync. Stateless — the admin API routes
    // build their own instance in app.ts.
    indexerSearch: createIndexerSearchService({
      store: indexerStore,
      credentialKey: config.credentialKey,
    }),
  };
  await registry.startup(moduleCtx);

  const store = createRedisSessionStore(redis);
  const startedAt = Date.now();
  const app = createApp({
    db,
    redis,
    store,
    config,
    logger,
    registry,
    moduleCtx,
    startedAt,
    enqueueJob: async (jobName, data, opts) => {
      const job = await queue.add(jobName, data, opts);
      return String(job.id);
    },
  });

  const server = app.listen(config.port, () => {
    logger.info({ port: config.port }, `Mediarr server listening on port ${config.port}`);
  });

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Shutting down');
    server.close();
    await worker.close();
    await queue.close();
    await redis.quit();
    await db.$client.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch(() => {
  // Deliberately does not log the error object: env-derived values (connection
  // strings, credentials) can flow into error messages. The structured logs
  // above already show the last successful startup step, which localizes the
  // failure to a subsystem.
  console.error(
    'Fatal startup error. Check configuration (see README.md), database, and Redis connectivity — the logs above show the last successful startup step.',
  );
  process.exit(1);
});