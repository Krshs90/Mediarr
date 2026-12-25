import { createDb, runMigrations, schema } from '@mediarr/db';
import { eq } from 'drizzle-orm';
import {
  attachJobFailureLogging,
  connectionOptionsFromUrl,
  createQueue,
  createWorker,
  JOB_NAMES,
} from '@mediarr/queue';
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
  createMusicBrainzClient,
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
  createOpenLibraryClient,
  runBookRegrade,
  runBooksImport,
} from '@mediarr/module-books';
import type { ModuleContext } from '@mediarr/module-api';
import { ConfigValidationError, loadConfig } from './config.js';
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
  INDEXER_BOOT_CHECK_JOB,
  INDEXER_HEALTH_INTERVAL_MS,
  runIndexerHealthJob,
} from './jobs/indexer-health.js';
import {
  DOWNLOAD_CLIENT_HEALTH_INTERVAL_MS,
  runDownloadClientHealthCheck,
} from './jobs/download-client-health.js';
import { LIBRARY_SYNC_INTERVAL_MS, runLibrarySync } from './jobs/library-sync.js';
import {
  DOWNLOAD_IMPORT_INTERVAL_MS,
  createDownloadImportSweep,
} from './jobs/download-import.js';
import type { DownloadImportDeps } from './download-import/pipeline.js';
import { createImportLock } from './download-import/lock.js';
import {
  createModuleImportGuard,
  enqueueModuleImports,
  runModuleImport,
} from './import-jobs.js';
import { createDownloadImportStore } from './download-import/store.js';
import { createDownloadImportSettingsStore } from './download-import/settings.js';
import { createFsOps } from './download-import/fsops.js';
import { createDownloadClientStore } from './download-clients/store.js';
import { createDownloadClientService } from './download-clients/service.js';
import { createDownloadDefaultsStore } from './download-clients/settings.js';
import { createRootFolderStore } from './root-folders/store.js';
import { createDownloadGrabStore } from './grabs/store.js';
import { createGrabService } from './grabs/service.js';
import { createTvWantedStore } from './tv-wanted/store.js';
import {
  TV_WANTED_SEARCH_INTERVAL_MS,
  runTvWantedSearch,
  type TvWantedSearchDeps,
} from './tv-wanted/search.js';
import { createMovieWantedStore } from './movie-wanted/store.js';
import {
  MOVIE_WANTED_SEARCH_INTERVAL_MS,
  runMovieWantedSearch,
  type MovieWantedSearchDeps,
} from './movie-wanted/search.js';
import { createMusicWantedStore } from './music-wanted/store.js';
import {
  MUSIC_WANTED_SEARCH_INTERVAL_MS,
  runMusicWantedSearch,
  type MusicWantedSearchDeps,
} from './music-wanted/search.js';
import { createBookWantedStore } from './book-wanted/store.js';
import {
  BOOK_WANTED_SEARCH_INTERVAL_MS,
  runBookWantedSearch,
  type BookWantedSearchDeps,
} from './book-wanted/search.js';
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
import {
  LIBRARY_SCAN_JOB_OPTS,
  POST_IMPORT_SYNC_RETRY_DELAY_MS,
  runLibraryScan,
} from './libraries/post-import.js';
import { createMediaServerStore } from './media-servers/store.js';
import { createMediaServerService } from './media-servers/service.js';
import { createIndexerStore } from './indexers/store.js';
import { createIndexerSearchService } from './indexers/search.js';
import { createIndexerService } from './indexers/service.js';
import { createIndexerSolverSettingsStore } from './indexers/solver.js';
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
  // One provider instance for the worker's refresh job and the MCP tools;
  // the module builds its own for the metadata routes.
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
  // The solver settings (#245) — one store backs the worker-side probes
  // and searches; the admin API builds its own in app.ts.
  const indexerSolverSettings = createIndexerSolverSettingsStore(db);
  const indexerHealthService = createIndexerService({
    store: indexerStore,
    credentialKey: config.credentialKey,
    solverSettings: indexerSolverSettings,
  });
  // One search instance backs both the module capability (ModuleContext
  // below) and the wanted-episode sweep (#29).
  const indexerSearchService = createIndexerSearchService({
    store: indexerStore,
    credentialKey: config.credentialKey,
    solverSettings: indexerSolverSettings,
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
  // Grab records (#29): one store backs the import sweep's attribution and
  // the wanted sweep's dedupe.
  const downloadGrabStore = createDownloadGrabStore(db);
  // The worker-side TV grab service (#29) for the wanted-episode sweep —
  // the admin API builds its own in app.ts.
  const tvGrabService = createGrabService({
    moduleId: 'tv',
    grabStore: downloadGrabStore,
    clientService: downloadClientService,
    defaultsStore: createDownloadDefaultsStore(db),
    rootFolderStore: createRootFolderStore(db),
    scopeExists: async (seriesId) => {
      const [row] = await db
        .select({ id: schema.tvSeries.id })
        .from(schema.tvSeries)
        .where(eq(schema.tvSeries.id, seriesId))
        .limit(1);
      return row !== undefined;
    },
  });
  // The worker-side movie grab service (#145) for the wanted-movie sweep —
  // the admin API builds its own in app.ts.
  const movieGrabService = createGrabService({
    moduleId: 'movies',
    grabStore: downloadGrabStore,
    clientService: downloadClientService,
    defaultsStore: createDownloadDefaultsStore(db),
    rootFolderStore: createRootFolderStore(db),
    scopeExists: async (movieId) => {
      const [row] = await db
        .select({ id: schema.movies.id })
        .from(schema.movies)
        .where(eq(schema.movies.id, movieId))
        .limit(1);
      return row !== undefined;
    },
  });
  // The worker-side music grab service (#161) for the wanted-album sweep —
  // the admin API builds its own in app.ts.
  const musicGrabService = createGrabService({
    moduleId: 'music',
    grabStore: downloadGrabStore,
    clientService: downloadClientService,
    defaultsStore: createDownloadDefaultsStore(db),
    rootFolderStore: createRootFolderStore(db),
    scopeExists: async (albumId) => {
      const [row] = await db
        .select({ id: schema.musicAlbums.id })
        .from(schema.musicAlbums)
        .where(eq(schema.musicAlbums.id, albumId))
        .limit(1);
      return row !== undefined;
    },
  });
  // The worker-side book grab service (#176) for the wanted-book sweep —
  // the admin API builds its own in app.ts.
  const bookGrabService = createGrabService({
    moduleId: 'books',
    grabStore: downloadGrabStore,
    clientService: downloadClientService,
    defaultsStore: createDownloadDefaultsStore(db),
    rootFolderStore: createRootFolderStore(db),
    scopeExists: async (bookId) => {
      const [row] = await db
        .select({ id: schema.bookBooks.id })
        .from(schema.bookBooks)
        .where(eq(schema.bookBooks.id, bookId))
        .limit(1);
      return row !== undefined;
    },
  });
  // Shared with the admin API's manual retry (#281).
  const importLock = createImportLock();
  const downloadImportDeps: DownloadImportDeps = {
    importLock,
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
      // Ephemeral like every scheduled job (#289): finished post-place
      // syncs must not pile up in Redis.
      const job = await queue.add(JOB_NAMES.moduleSync, {}, {
        removeOnComplete: true,
        removeOnFail: true,
      });
      return String(job.id);
    },
    // Post-import catch-up (#294): the library.scan job below.
    enqueueLibraryScan: (moduleIds) =>
      queue.add(JOB_NAMES.libraryScan, { moduleIds }, LIBRARY_SCAN_JOB_OPTS),
    grabStore: downloadGrabStore,
  };
  const downloadImportSweep = createDownloadImportSweep(downloadImportDeps, logger);
  const tvWantedSearchDeps: TvWantedSearchDeps = {
    wantedStore: createTvWantedStore(db),
    grabStore: downloadGrabStore,
    grabService: tvGrabService,
    indexerSearch: indexerSearchService,
    indexerStore,
    profileStore: createQualityProfileStore(db, 'tv'),
  };
  const movieWantedSearchDeps: MovieWantedSearchDeps = {
    wantedStore: createMovieWantedStore(db),
    grabStore: downloadGrabStore,
    grabService: movieGrabService,
    indexerSearch: indexerSearchService,
    indexerStore,
    profileStore: createQualityProfileStore(db, 'movies'),
  };
  const musicWantedSearchDeps: MusicWantedSearchDeps = {
    wantedStore: createMusicWantedStore(db),
    grabStore: downloadGrabStore,
    grabService: musicGrabService,
    indexerSearch: indexerSearchService,
    indexerStore,
    profileStore: createQualityProfileStore(db, 'music'),
  };
  const bookWantedSearchDeps: BookWantedSearchDeps = {
    wantedStore: createBookWantedStore(db),
    grabStore: downloadGrabStore,
    grabService: bookGrabService,
    indexerSearch: indexerSearchService,
    indexerStore,
    profileStore: createQualityProfileStore(db, 'books'),
  };
  // One attribution run per module at a time (#289). The queue's dedupe ids
  // already keep a module's import jobs apart; these are the in-process
  // guard — an overlapping run becomes one more pass of the running import
  // instead of racing its find-then-create rows.
  const moduleImportGuards = {
    tv: createModuleImportGuard(),
    movies: createModuleImportGuard(),
    music: createModuleImportGuard(),
    books: createModuleImportGuard(),
  };
  const worker = createWorker(connection, {
    [JOB_NAMES.moduleSync]: async (job) => {
      const summary = await runLibrarySync(job.data, librarySyncDeps, logger);
      logger.info(summary, 'Module sync job completed');
      // Library attribution chains after sync (#29): placed files reach the
      // module tables without a manual import trigger. The media server's
      // own scan cadence remains the pacing factor; a failed enqueue is
      // logged, never fatal — the daily sweep is the backstop. The
      // module's dedupe id (#289 — the same one the manual trigger uses)
      // collapses a chained import into a waiting one; if one is already
      // running, which listed its items before this sync's rows existed, a
      // single follow-up run is queued behind it.
      await enqueueModuleImports(
        async (jobName, data, opts) => {
          const job = await queue.add(jobName, data, opts);
          return String(job.id);
        },
        logger,
      );
    },
    [JOB_NAMES.libraryScan]: async (job) => {
      // Post-import catch-up (#294): request the media-server scans, then
      // queue the delayed re-sync that runs after they have scanned — the
      // walk chains the module imports (#289) and the library catches up
      // without waiting for the daily sweep.
      const result = await runLibraryScan(
        job,
        librarySyncDeps,
        () =>
          queue.add(JOB_NAMES.moduleSync, {}, {
            delay: POST_IMPORT_SYNC_RETRY_DELAY_MS,
            removeOnComplete: true,
            removeOnFail: true,
          }),
        logger,
      );
      logger.info(result, 'Library scan job completed');
    },
    [JOB_NAMES.mediaServerHealth]: async () => {
      const sweep = await runMediaServerHealthCheck(mediaServerHealthService, logger);
      logger.info(sweep, 'Media server health sweep completed');
    },
    [JOB_NAMES.indexerHealth]: async (job) => {
      const sweep = await runIndexerHealthJob(
        job.data,
        indexerHealthService,
        (data, opts) => queue.add(JOB_NAMES.indexerHealth, data, opts),
        logger,
      );
      logger.info(sweep, 'Indexer health sweep completed');
    },
    [JOB_NAMES.downloadClientHealth]: async () => {
      const sweep = await runDownloadClientHealthCheck(downloadClientService, logger);
      logger.info(sweep, 'Download client health sweep completed');
    },
    [JOB_NAMES.downloadImport]: async () => {
      const summary = await downloadImportSweep();
      if (summary === null) {
        logger.info('Download import sweep skipped: the previous one is still running');
        return;
      }
      logger.info(summary, 'Download import sweep completed');
    },
    [JOB_NAMES.tvWantedSearch]: async () => {
      const summary = await runTvWantedSearch(tvWantedSearchDeps, logger);
      logger.info(summary, 'TV wanted-episode search completed');
    },
    [JOB_NAMES.tvImport]: async () => {
      await runModuleImport(moduleImportGuards.tv, logger, 'TV', async () => {
        // The opt-in is read per run (issue #98): a settings change applies
        // to the next import without a restart.
        const filenameSeriesAttribution = await filenameAttributionStore.getEnabled();
        const summary = await runTvImport(createTvImportStore(db), {
          filenameSeriesAttribution,
        });
        logger.info(summary, 'TV import completed');
      });
    },
    [JOB_NAMES.movieWantedSearch]: async () => {
      const summary = await runMovieWantedSearch(movieWantedSearchDeps, logger);
      logger.info(summary, 'Movie wanted search completed');
    },
    [JOB_NAMES.musicWantedSearch]: async () => {
      const summary = await runMusicWantedSearch(musicWantedSearchDeps, logger);
      logger.info(summary, 'Music wanted search completed');
    },
    [JOB_NAMES.booksWantedSearch]: async () => {
      const summary = await runBookWantedSearch(bookWantedSearchDeps, logger);
      logger.info(summary, 'Books wanted search completed');
    },
    [JOB_NAMES.movieImport]: async () => {
      await runModuleImport(moduleImportGuards.movies, logger, 'Movie', async () => {
        const summary = await runMovieImport(createMovieImportStore(db));
        logger.info(summary, 'Movie import completed');
      });
    },
    [JOB_NAMES.musicImport]: async () => {
      await runModuleImport(moduleImportGuards.music, logger, 'Music', async () => {
        const summary = await runMusicImport(createMusicImportStore(db));
        logger.info(summary, 'Music import completed');
      });
    },
    [JOB_NAMES.booksImport]: async () => {
      await runModuleImport(moduleImportGuards.books, logger, 'Books', async () => {
        const summary = await runBooksImport(createBooksImportStore(db));
        logger.info(summary, 'Books import completed');
      });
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
  // Failed jobs leave no trace without listeners (#288) — scheduled jobs are
  // removed from Redis on failure, so the log is the only record.
  attachJobFailureLogging(worker, logger);
  // BullMQ 6 job schedulers are idempotent by id: restarting Mediarr updates
  // the existing schedule instead of stacking duplicates. Only a new or
  // re-timed scheduler runs its first job right away; an unchanged one keeps
  // its pending slot, so a restart alone waits out the rest of the interval.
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
  // An hour is too long to show pre-restart outcomes (say, after fixing the
  // container's network), so boot requests its own check.
  await queue.add(
    JOB_NAMES.indexerHealth,
    INDEXER_BOOT_CHECK_JOB.data,
    INDEXER_BOOT_CHECK_JOB.opts,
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
  // Wanted-episode auto-search (#29): searches missing episodes through the
  // indexer fan-out and auto-grabs compliant releases; the per-sweep budget
  // bounds the indexer load.
  await queue.upsertJobScheduler(
    JOB_NAMES.tvWantedSearch,
    { every: TV_WANTED_SEARCH_INTERVAL_MS },
    {
      name: JOB_NAMES.tvWantedSearch,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Wanted-movie auto-search (#145): the movie-side mirror — searches
  // missing movies through the indexer fan-out and auto-grabs compliant
  // releases; same cadence and budget posture as the episode sweep.
  await queue.upsertJobScheduler(
    JOB_NAMES.movieWantedSearch,
    { every: MOVIE_WANTED_SEARCH_INTERVAL_MS },
    {
      name: JOB_NAMES.movieWantedSearch,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Wanted-album auto-search (#161): the music-side mirror — searches
  // incomplete albums through the indexer fan-out and auto-grabs releases
  // that name both artist and album; same cadence and budget posture.
  await queue.upsertJobScheduler(
    JOB_NAMES.musicWantedSearch,
    { every: MUSIC_WANTED_SEARCH_INTERVAL_MS },
    {
      name: JOB_NAMES.musicWantedSearch,
      data: {},
      opts: { removeOnComplete: true, removeOnFail: true },
    },
  );
  // Wanted-book auto-search (#176): the books-side mirror — searches
  // missing books through the indexer fan-out and auto-grabs releases
  // that name both author and book title; same cadence and budget posture.
  await queue.upsertJobScheduler(
    JOB_NAMES.booksWantedSearch,
    { every: BOOK_WANTED_SEARCH_INTERVAL_MS },
    {
      name: JOB_NAMES.booksWantedSearch,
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
  // MusicBrainz and OpenLibrary are anonymous — no API key, so no config
  // gating (#39/#43) — and allow about one request per second. The throttle
  // lives in the client, so the module routes and the MCP tools (#217)
  // share one instance of each.
  const musicMetadataProvider = createMusicBrainzClient();
  const booksMetadataProvider = createOpenLibraryClient();
  registry.register(createMusicModule({ metadataProvider: musicMetadataProvider }));
  registry.register(createBooksModule({ metadataProvider: booksMetadataProvider }));

  const moduleCtx: ModuleContext = {
    db,
    logger: {
      info: (msg) => logger.info(msg),
      warn: (msg) => logger.warn(msg),
      error: (msg) => logger.error(msg),
    },
    enqueueJob: async (jobName, data) => {
      // Ephemeral like every scheduled job (#289): no module reads job
      // state back, and finished jobs must not pile up in Redis.
      const job = await queue.add(jobName, data, {
        removeOnComplete: true,
        removeOnFail: true,
      });
      return String(job.id);
    },
    // Indexer search fan-out for modules (issue #78): the in-process
    // equivalent of Prowlarr's app sync. The same instance backs the
    // wanted-episode sweep (#29); the admin API routes build their own.
    indexerSearch: indexerSearchService,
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
    metadataProviders: {
      tvMetadataProvider: tmdbProvider,
      movieMetadataProvider: movieTmdbProvider,
      musicMetadataProvider,
      booksMetadataProvider,
    },
    startedAt,
    importLock,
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

main().catch((error: unknown) => {
  if (error instanceof ConfigValidationError) {
    // loadConfig throws before main() builds its logger, so build one here
    // at a fixed level — a startup failure must print whatever LOG_LEVEL
    // says (createLogger reads only logLevel; nodeEnv is inert). The
    // problems are hand-written constant hints, never env values (see
    // fixHintFor in config.ts), but they ride an env-derived error object:
    // console sinks trip CodeQL's js/clear-text-logging on exactly that,
    // while the pino logger the server logs through does not.
    const startupLogger = createLogger({ logLevel: 'info', nodeEnv: 'production' });
    startupLogger.error(
      { problems: error.problems },
      'Fatal startup error: invalid environment configuration. ' +
        'Fix the listed variables and restart (see docs/configuration.md).',
    );
    process.exit(1);
  }
  // Deliberately does not log the error object: env-derived values (connection
  // strings, credentials) can flow into error messages. The structured logs
  // above already show the last successful startup step, which localizes the
  // failure to a subsystem.
  console.error(
    'Fatal startup error. Check configuration (see README.md), database, and Redis connectivity — the logs above show the last successful startup step.',
  );
  process.exit(1);
});