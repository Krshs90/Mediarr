import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { API_PREFIX } from '@mediarr/shared';
import { JOB_NAMES, type JobName } from '@mediarr/queue';
import {
  createTmdbClient,
  createTvCalendarStore,
  createTvSeriesStore,
} from '@mediarr/module-tv';
import { createMovieLibraryStore, createTmdbMovieClient } from '@mediarr/module-movies';
import { createMusicBrainzClient, createMusicLibraryStore } from '@mediarr/module-music';
import { createBooksLibraryStore, createOpenLibraryClient } from '@mediarr/module-books';
import type { Logger } from './lib/logger.js';
import { authRoutes } from './auth/routes.js';
import { requireAdmin, requireAuth } from './auth/middleware.js';
import { originGuard } from './lib/csrf.js';
import { createLoginThrottle, createRedisLoginThrottleStore } from './lib/login-throttle.js';
import { createRequestLogging } from './lib/request-logging.js';
import { healthRoutes } from './routes/health.js';
import { createMediaServerStore } from './media-servers/store.js';
import { createMediaServerService } from './media-servers/service.js';
import { mediaServerRoutes } from './media-servers/routes.js';
import {
  createMediaItemArtworkService,
  createMediaItemArtworkStore,
  mediaItemArtworkRoutes,
} from './media-servers/artwork.js';
import { createLibraryStore } from './libraries/store.js';
import { LIBRARY_SCAN_JOB_OPTS } from './libraries/post-import.js';
import { createLibraryService } from './libraries/service.js';
import { libraryRoutes } from './libraries/routes.js';
import { createIndexerStore } from './indexers/store.js';
import { createIndexerService } from './indexers/service.js';
import { createIndexerSearchService } from './indexers/search.js';
import { createIndexerCheckTrigger } from './jobs/indexer-health.js';
import { indexerRoutes } from './indexers/routes.js';
import { createIndexerSolverSettingsStore } from './indexers/solver.js';
import { createDownloadClientStore } from './download-clients/store.js';
import { createDownloadClientService } from './download-clients/service.js';
import { createDownloadDefaultsStore } from './download-clients/settings.js';
import { downloadClientRoutes } from './download-clients/routes.js';
import { createDownloadImportStore } from './download-import/store.js';
import { createDownloadImportSettingsStore } from './download-import/settings.js';
import { createDownloadImportTrigger, downloadImportRoutes } from './download-import/routes.js';
import { retryDownloadImport } from './download-import/pipeline.js';
import { createFsOps } from './download-import/fsops.js';
import type { ImportLock } from './download-import/lock.js';
import { createDownloadGrabStore } from './grabs/store.js';
import { createGrabService } from './grabs/service.js';
import { bookGrabRoutes, movieGrabRoutes, musicGrabRoutes, tvGrabRoutes } from './grabs/routes.js';
import { createTvImportTrigger, tvImportRoutes } from './tv-import/routes.js';
import { createMoviesImportTrigger, moviesImportRoutes } from './movies-import/routes.js';
import { createMusicImportTrigger, musicImportRoutes } from './music-import/routes.js';
import { createBooksImportTrigger, booksImportRoutes } from './books-import/routes.js';
import { createBookRegradeTrigger, bookRegradeRoutes } from './book-regrade/routes.js';
import { createBookNamingStore } from './book-naming/store.js';
import { createBookNamingService } from './book-naming/service.js';
import { bookNamingRoutes } from './book-naming/routes.js';
import { createBooksManagementStore } from './books-management/store.js';
import { createBookManagementService } from './books-management/service.js';
import { bookManagementRoutes } from './books-management/routes.js';
import { createMusicRegradeTrigger, musicRegradeRoutes } from './music-regrade/routes.js';
import { createMusicNamingStore } from './music-naming/store.js';
import { createMusicNamingService } from './music-naming/service.js';
import { musicNamingRoutes } from './music-naming/routes.js';
import { createMusicManagementStore } from './music-management/store.js';
import { createMusicManagementService } from './music-management/service.js';
import { musicManagementRoutes } from './music-management/routes.js';
import {
  createMoviesMetadataRefreshTrigger,
  moviesMetadataRefreshRoutes,
} from './movies-refresh/routes.js';
import { createMovieCollectionAdminStore } from './movies-collections/store.js';
import { moviesCollectionRoutes } from './movies-collections/routes.js';
import { createMoviesRegradeTrigger, moviesRegradeRoutes } from './movies-regrade/routes.js';
import { createMovieManagementStore } from './movie-management/store.js';
import { createMovieManagementService } from './movie-management/service.js';
import { movieManagementRoutes } from './movie-management/routes.js';
import { createMovieNamingStore } from './movie-naming/store.js';
import { createMovieNamingService } from './movie-naming/service.js';
import { movieNamingRoutes } from './movie-naming/routes.js';
import { createTvMetadataRefreshTrigger, tvMetadataRefreshRoutes } from './tv-refresh/routes.js';
import { createTvRegradeTrigger, tvRegradeRoutes } from './tv-regrade/routes.js';
import { createRootFolderStore } from './root-folders/store.js';
import { createRootFolderService } from './root-folders/service.js';
import { createBoundedProbe, probeRootFolderPath } from './root-folders/path-probe.js';
import { rootFolderRoutes } from './root-folders/routes.js';
import { createQualityProfileModule } from './quality-profiles/module.js';
import {
  BOOKS_MODULE,
  MOVIES_MODULE,
  MUSIC_MODULE,
  TV_MODULE,
} from './quality-profiles/modules.js';
import { createTvSeriesAdminStore } from './tv-series/store.js';
import { createTvSeriesService } from './tv-series/service.js';
import { tvSeriesRoutes } from './tv-series/routes.js';
import { createEpisodeNamingStore } from './episode-naming/store.js';
import { createEpisodeNamingService } from './episode-naming/service.js';
import { episodeNamingRoutes } from './episode-naming/routes.js';
import { createFilenameAttributionStore } from './filename-attribution/store.js';
import { filenameAttributionRoutes } from './filename-attribution/routes.js';
import { createUserStore } from './users/store.js';
import { createUserService } from './users/service.js';
import { userRoutes } from './users/routes.js';
import { createApiTokenStore } from './api-tokens/store.js';
import { createApiTokenService } from './api-tokens/service.js';
import { apiTokenRoutes } from './api-tokens/routes.js';
import { mcpAuthContext } from './mcp/auth.js';
import { mcpRoutes } from './mcp/routes.js';
import { createMcpServer } from './mcp/server.js';
import { createDbLibrarySearch } from './mcp/library-search.js';
import type { McpToolDeps } from './mcp/tools.js';
import type { ModuleRegistry } from './modules/registry.js';
import { createModuleVisibilityStore } from './modules/visibility.js';
import { moduleVisibilityRoutes } from './modules/visibility-routes.js';
import type { ModuleContext } from '@mediarr/module-api';
import type { ServerConfig } from './config.js';
import type { SessionStore } from './auth/sessions.js';
import type { MediarrDb } from '@mediarr/db';
import type { Redis } from 'ioredis';
import { SERVER_VERSION } from './version.js';

export interface AppDeps {
  db: MediarrDb;
  redis: Redis;
  store: SessionStore;
  config: ServerConfig;
  logger: Logger;
  registry: ModuleRegistry;
  moduleCtx: ModuleContext;
  startedAt: number;
  /** The worker's import lock: the manual retry (#281) must not overlap the sweep. */
  importLock: ImportLock;
  /**
   * Enqueues a background job and returns the (possibly deduplicated) job
   * id. Distinct from moduleCtx.enqueueJob because sync triggers pass BullMQ
   * opts (dedupe ids, removal policies) that the module contract lacks.
   */
  enqueueJob(
    jobName: JobName,
    data: unknown,
    opts?: {
      jobId?: string;
      /** Retries with backoff — the post-import scan outlasts a media-server outage (#294). */
      attempts?: number;
      backoff?: { type: string; delay: number };
      deduplication?: { id: string; keepLastIfActive?: boolean };
      removeOnComplete?: boolean;
      removeOnFail?: boolean;
    },
  ): Promise<string>;
}

export function createApp(deps: AppDeps): Express {
  const app = express();

  app.disable('x-powered-by');
  // Each proxy in front appends the address it saw to X-Forwarded-For, so
  // req.ip (which login throttling keys on) is the client's only when this
  // matches the real number of proxies. The bundled nginx alone is 1.
  app.set('trust proxy', deps.config.trustProxyHops);
  app.use(helmet());
  // Mounted before anything that can reject a request: a body express.json
  // refuses or an origin the guard blocks skips every later middleware, so
  // logging mounted after them would leave those requests without a trace.
  app.use(createRequestLogging(deps.logger));
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));
  app.use(originGuard());

  app.use(
    `${API_PREFIX}/health`,
    healthRoutes({
      db: deps.db,
      redis: deps.redis,
      version: SERVER_VERSION,
      startedAt: deps.startedAt,
    }),
  );
  // Login throttling: Redis-backed per-IP and per-username counters with an
  // escalating username lockout (issue #15), applied before the auth router
  // so every login attempt is counted. The middleware itself skips anything
  // but POST; app.use matches at least every path spelling the router's
  // POST /login does (trailing slash, casing), so none gets around it.
  const loginThrottle = createLoginThrottle({
    store: createRedisLoginThrottleStore(deps.redis),
    options: {
      windowSeconds: deps.config.loginRateLimitWindowSeconds,
      maxAttempts: deps.config.loginRateLimitMax,
      lockoutBaseSeconds: deps.config.loginLockoutBaseSeconds,
      lockoutMaxSeconds: deps.config.loginLockoutMaxSeconds,
    },
    logger: deps.logger,
  });
  // The hand-rolled LoginThrottleStore middleware IS the rate limiter for
  // logins; CodeQL's missing-rate-limiting query only recognizes library
  // limiters, so this mount is excluded via the codeql comment below.
  // codeql[js/missing-rate-limiting]
  app.use(`${API_PREFIX}/auth/login`, loginThrottle.middleware);
  const userStore = createUserStore(deps.db);
  const userService = createUserService({
    userStore,
    sessionStore: deps.store,
  });
  app.use(
    `${API_PREFIX}/auth`,
    authRoutes({
      db: deps.db,
      store: deps.store,
      config: deps.config,
      logger: deps.logger,
      // A successful login clears the username counters and takes its own
      // attempt back off the IP counter; failures from that IP stay counted.
      onLoginSuccess: (who) => loginThrottle.recordSuccess(who),
      users: userService,
    }),
  );
  // API tokens (issue #215): bearer credentials for agents and programmatic
  // access. The resolver feeds requireAuth's bearer fallback, so a token
  // works on every authenticated route; the MCP endpoint (M16) reuses the
  // same chain instead of growing a parallel auth path.
  const apiTokenService = createApiTokenService({
    tokenStore: createApiTokenStore(deps.db),
    userStore,
    sessionStore: deps.store,
  });
  const requireAuthMiddleware = requireAuth(deps.store, apiTokenService.resolveSession);
  // Mounted after the general /auth router, which answers none of these
  // paths and falls through; every route here requires a session (cookie or
  // bearer).
  app.use(
    `${API_PREFIX}/auth/tokens`,
    requireAuthMiddleware,
    apiTokenRoutes({ service: apiTokenService }),
  );
  // MCP endpoint (issues #216/#217): stateless Streamable HTTP for agents.
  // It reuses the exact bearer chain above — a token that works on REST
  // works here — and the global express.json() has already parsed POST
  // bodies, which the SDK transport consumes through its documented
  // pre-parsed-body path, so no raw-body middleware is needed on this
  // mount. The read tools (slice C) consume the deps bundle below: module
  // stores over the db, metadata providers from config — the same posture
  // the module routers take, TMDB gated on the API key, the anonymous
  // providers always built — and the indexer fan-out the module context
  // already carries. Built once; the endpoint's per-request servers
  // register the same stateless tools against them.
  const mcpToolDeps: McpToolDeps = {
    librarySearch: createDbLibrarySearch(deps.db),
    tvSeriesStore: createTvSeriesStore(deps.db),
    tvCalendarStore: createTvCalendarStore(deps.db),
    movieLibraryStore: createMovieLibraryStore(deps.db),
    musicLibraryStore: createMusicLibraryStore(deps.db),
    booksLibraryStore: createBooksLibraryStore(deps.db),
    tvMetadataProvider: deps.config.tmdbApiKey
      ? createTmdbClient({ apiKey: deps.config.tmdbApiKey })
      : null,
    movieMetadataProvider: deps.config.tmdbApiKey
      ? createTmdbMovieClient({ apiKey: deps.config.tmdbApiKey })
      : null,
    musicMetadataProvider: createMusicBrainzClient(),
    booksMetadataProvider: createOpenLibraryClient(),
    indexerSearch: deps.moduleCtx.indexerSearch,
    logger: deps.logger,
  };
  app.use(
    `${API_PREFIX}/mcp`,
    requireAuthMiddleware,
    mcpAuthContext(),
    mcpRoutes({ createServer: () => createMcpServer(mcpToolDeps) }),
  );
  app.get(`${API_PREFIX}/modules`, requireAuthMiddleware, (_req, res) => {
    res.json(deps.registry.list());
  });
  // Module visibility (#166): the global hidden-module list — a
  // presentational preference applied to every user (the issue decision).
  // Any signed-in user reads it; the web filters its navigation, dashboard
  // cards and settings tabs from it. The PUT re-applies requireAdmin
  // route-locally. Mounted ahead of the trailing /modules/:id loop so the
  // exact path wins over a module-id match.
  app.use(
    `${API_PREFIX}/modules/visibility`,
    requireAuthMiddleware,
    moduleVisibilityRoutes({ store: createModuleVisibilityStore(deps.db) }),
  );
  // The artwork proxy (issue #172) is the ONE user-scoped route on the
  // media-servers prefix — the music UI shows artist/album art to every
  // signed-in user. It must mount BEFORE the admin-only router below: its
  // single route answers, and every other path falls through to the admin
  // mount (which re-applies requireAuth + requireAdmin).
  app.use(
    `${API_PREFIX}/media-servers`,
    requireAuthMiddleware,
    mediaItemArtworkRoutes({
      service: createMediaItemArtworkService({
        store: createMediaItemArtworkStore(deps.db),
        credentialKey: deps.config.credentialKey,
      }),
    }),
  );
  // Media-server management is admin-only: credentials and library topology
  // are infrastructure configuration, not user content.
  const mediaServerStore = createMediaServerStore(deps.db);
  const mediaServerService = createMediaServerService({
    store: mediaServerStore,
    credentialKey: deps.config.credentialKey,
  });
  const libraryService = createLibraryService({
    libraryStore: createLibraryStore(deps.db),
    mediaServerStore,
    enqueueJob: deps.enqueueJob,
  });
  app.use(
    `${API_PREFIX}/media-servers`,
    requireAuthMiddleware,
    requireAdmin,
    mediaServerRoutes({ service: mediaServerService, sync: libraryService }),
  );
  // Library listing and sync triggers are infrastructure configuration too.
  app.use(
    `${API_PREFIX}/libraries`,
    requireAuthMiddleware,
    requireAdmin,
    libraryRoutes({ service: libraryService }),
  );
  // Indexer configuration (issue #76) and search fan-out (issue #78):
  // admin-only infrastructure config like media servers — search sources,
  // their encrypted API keys, and the query surface the TV module consumes
  // in-process via ModuleContext.indexerSearch.
  const indexerStore = createIndexerStore(deps.db);
  // The FlareSolverr solver settings (#245) — one store backs the admin
  // API's GET/PUT /solver and the probe/search solver composition.
  const indexerSolverSettings = createIndexerSolverSettingsStore(deps.db);
  app.use(
    `${API_PREFIX}/indexers`,
    requireAuthMiddleware,
    requireAdmin,
    indexerRoutes({
      service: createIndexerService({
        store: indexerStore,
        credentialKey: deps.config.credentialKey,
        solverSettings: indexerSolverSettings,
        requestCheck: createIndexerCheckTrigger(deps.enqueueJob, deps.logger),
      }),
      search: createIndexerSearchService({
        store: indexerStore,
        credentialKey: deps.config.credentialKey,
        solverSettings: indexerSolverSettings,
      }),
      solver: indexerSolverSettings,
    }),
  );
  // Download-client management (issue #30): torrent clients the modules
  // grab through — admin-only infrastructure configuration like media
  // servers and indexers. Torrents are addressed by info hash under their
  // client; the settings UI (#33) and import pipeline (#32) build on this.
  app.use(
    `${API_PREFIX}/download-clients`,
    requireAuthMiddleware,
    requireAdmin,
    downloadClientRoutes({
      service: createDownloadClientService({
        store: createDownloadClientStore(deps.db),
        credentialKey: deps.config.credentialKey,
        defaultsStore: createDownloadDefaultsStore(deps.db),
      }),
    }),
  );
  // Download→library import pipeline (issue #32): the report surface and
  // settings for the job that places completed torrents' files into module
  // root folders. Admin-only global infrastructure like the download
  // clients; the settings UI (#33) builds on the same surface.
  const downloadImportStore = createDownloadImportStore(deps.db);
  const downloadImportSettings = createDownloadImportSettingsStore(deps.db);
  app.use(
    `${API_PREFIX}/download-imports`,
    requireAuthMiddleware,
    requireAdmin,
    downloadImportRoutes({
      store: downloadImportStore,
      settings: downloadImportSettings,
      triggerSweep: createDownloadImportTrigger(deps.enqueueJob),
      // Manual retry (#281): re-runs one failed torrent's import on demand.
      // The admin API builds its own pipeline deps — the same pattern as
      // the grab services above.
      retryImport: (row) =>
        retryDownloadImport(
          {
            clientService: createDownloadClientService({
              store: createDownloadClientStore(deps.db),
              credentialKey: deps.config.credentialKey,
              defaultsStore: createDownloadDefaultsStore(deps.db),
            }),
            importStore: downloadImportStore,
            settingsStore: downloadImportSettings,
            rootFolderStore: createRootFolderStore(deps.db),
            namingFormats: {
              tv: () => createEpisodeNamingStore(deps.db).getFormat(),
              movies: () => createMovieNamingStore(deps.db).getFormat(),
              music: () => createMusicNamingStore(deps.db).getFormat(),
              books: () => createBookNamingStore(deps.db).getFormat(),
            },
            fsOps: createFsOps(),
            // Ephemeral like every scheduled job (#289): finished post-retry
            // syncs must not pile up in Redis.
            enqueueModuleSync: async () =>
              deps.enqueueJob(JOB_NAMES.moduleSync, {}, {
                removeOnComplete: true,
                removeOnFail: true,
              }),
            // Post-import catch-up (#294): the worker asks the media servers
            // to scan, so an unreachable one cannot hold up this request.
            enqueueLibraryScan: (moduleIds) =>
              deps.enqueueJob(JOB_NAMES.libraryScan, { moduleIds }, LIBRARY_SCAN_JOB_OPTS),
            grabStore: createDownloadGrabStore(deps.db),
            importLock: deps.importLock,
          },
          row,
          deps.logger,
        ),
    }),
  );
  // TV library import (issue #88): a whole-library operation like sync, so
  // admin-only with the same 202 + job-id trigger shape. The fixed dedupe
  // id caps repeat triggers at the running job plus one follow-up (#289),
  // so the trigger cannot amplify work.
  app.use(`${API_PREFIX}/tv`, requireAuthMiddleware, requireAdmin, tvImportRoutes({ triggerImport: createTvImportTrigger(deps.enqueueJob) }));
  // Movie library import (issue #144): a whole-library operation like the
  // TV import — admin-only with the same 202 + job-id trigger shape and
  // fixed dedupe id.
  app.use(`${API_PREFIX}/movies`, requireAuthMiddleware, requireAdmin, moviesImportRoutes({ triggerImport: createMoviesImportTrigger(deps.enqueueJob) }));
  // Music library import (issue #160): a whole-library operation like the
  // TV/movie imports — admin-only with the same 202 + job-id trigger shape
  // and fixed dedupe id.
  app.use(`${API_PREFIX}/music`, requireAuthMiddleware, requireAdmin, musicImportRoutes({ triggerImport: createMusicImportTrigger(deps.enqueueJob) }));
  // Books library import (issue #175): a whole-library operation like the
  // TV/movie/music imports — admin-only with the same 202 + job-id trigger
  // shape and fixed dedupe id.
  app.use(`${API_PREFIX}/books`, requireAuthMiddleware, requireAdmin, booksImportRoutes({ triggerImport: createBooksImportTrigger(deps.enqueueJob) }));
  // Book quality profiles (issue #205; management was #45): one shared
  // factory serves every module — admin-only, the seeded default ("Any")
  // is protected from deletion; author assignment lives under /books with
  // the other books config (Readarr assigns profiles per author).
  const bookQualityProfiles = createQualityProfileModule(BOOKS_MODULE, {
    db: deps.db,
    // Profile edits, removals and author reassignments sweep the library
    // (#45); same fixed dedupe id as the manual trigger.
    triggerRegrade: createBookRegradeTrigger(deps.enqueueJob),
  });
  app.use(
    `${API_PREFIX}/books/quality-profiles`,
    requireAuthMiddleware,
    requireAdmin,
    bookQualityProfiles.managementRoutes,
  );
  app.use(
    `${API_PREFIX}/books`,
    requireAuthMiddleware,
    requireAdmin,
    bookQualityProfiles.assignmentRoutes,
  );
  // Book re-grade (issue #45): re-parses stored edition qualities across
  // the library. Admin-only with the same 202 + job-id trigger shape;
  // profile edits enqueue the same job best-effort (see the
  // quality-profiles service).
  app.use(
    `${API_PREFIX}/books`,
    requireAuthMiddleware,
    requireAdmin,
    bookRegradeRoutes({ triggerRegrade: createBookRegradeTrigger(deps.enqueueJob) }),
  );
  // Book naming (issue #45): settings-level books configuration and its
  // preview — admin-only like the rest of the /books config surface.
  // Preview renders only; actual file renaming executes in M10.
  app.use(
    `${API_PREFIX}/books/naming`,
    requireAuthMiddleware,
    requireAdmin,
    bookNamingRoutes({
      service: createBookNamingService({ store: createBookNamingStore(deps.db) }),
    }),
  );
  // Books-library management (issue #46): the author and book monitored
  // toggles — admin-only like the rest of the /books config surface; the
  // user-scoped reads live on the module router
  // (GET /api/v1/modules/books/library). Books have no manual-identify
  // flow: OpenLibrary matching happens during library import (#175).
  app.use(
    `${API_PREFIX}/books`,
    requireAuthMiddleware,
    requireAdmin,
    bookManagementRoutes({
      service: createBookManagementService({ store: createBooksManagementStore(deps.db) }),
    }),
  );
  // Books grabs (#176): the manual half of the books acquisition chain —
  // the mirror of the music mount (#161): admin-only, and the wanted-book
  // sweep (#176) runs the same parameterized grab service worker-side.
  const grabBooksDefaultsStore = createDownloadDefaultsStore(deps.db);
  const grabBooksManagementStore = createBooksManagementStore(deps.db);
  app.use(
    `${API_PREFIX}/books/grabs`,
    requireAuthMiddleware,
    requireAdmin,
    bookGrabRoutes({
      service: createGrabService({
        moduleId: 'books',
        grabStore: createDownloadGrabStore(deps.db),
        clientService: createDownloadClientService({
          store: createDownloadClientStore(deps.db),
          credentialKey: deps.config.credentialKey,
          defaultsStore: grabBooksDefaultsStore,
        }),
        defaultsStore: grabBooksDefaultsStore,
        rootFolderStore: createRootFolderStore(deps.db),
        scopeExists: async (bookId) =>
          (await grabBooksManagementStore.getBook(bookId)) !== null,
      }),
    }),
  );
  // Music quality profiles (issue #205; management was #41): one shared
  // factory serves every module — admin-only, the seeded default ("Any")
  // is protected from deletion; artist assignment lives under /music with
  // the other music config (Lidarr assigns profiles per artist).
  const musicQualityProfiles = createQualityProfileModule(MUSIC_MODULE, {
    db: deps.db,
    // Profile edits, removals and artist reassignments sweep the library
    // (#41); same fixed dedupe id as the manual trigger.
    triggerRegrade: createMusicRegradeTrigger(deps.enqueueJob),
  });
  app.use(
    `${API_PREFIX}/music/quality-profiles`,
    requireAuthMiddleware,
    requireAdmin,
    musicQualityProfiles.managementRoutes,
  );
  app.use(
    `${API_PREFIX}/music`,
    requireAuthMiddleware,
    requireAdmin,
    musicQualityProfiles.assignmentRoutes,
  );
  // Music-library management (issue #42): the artist and album monitored
  // toggles — admin-only like the rest of the /music config surface; the
  // user-scoped reads live on the module router
  // (GET /api/v1/modules/music/library). Music has no manual-identify
  // flow (contrast movieManagementRoutes): MBID matching happens during
  // library import (#160).
  app.use(
    `${API_PREFIX}/music`,
    requireAuthMiddleware,
    requireAdmin,
    musicManagementRoutes({
      service: createMusicManagementService({ store: createMusicManagementStore(deps.db) }),
    }),
  );
  // Music grabs (#161): the manual half of the music acquisition chain —
  // the mirror of the movie mount (#145): admin-only, and the wanted-album
  // sweep (#161) runs the same parameterized grab service worker-side.
  const grabMusicDefaultsStore = createDownloadDefaultsStore(deps.db);
  const grabMusicAlbumStore = createMusicManagementStore(deps.db);
  app.use(
    `${API_PREFIX}/music/grabs`,
    requireAuthMiddleware,
    requireAdmin,
    musicGrabRoutes({
      service: createGrabService({
        moduleId: 'music',
        grabStore: createDownloadGrabStore(deps.db),
        clientService: createDownloadClientService({
          store: createDownloadClientStore(deps.db),
          credentialKey: deps.config.credentialKey,
          defaultsStore: grabMusicDefaultsStore,
        }),
        defaultsStore: grabMusicDefaultsStore,
        rootFolderStore: createRootFolderStore(deps.db),
        scopeExists: async (albumId) =>
          (await grabMusicAlbumStore.getAlbum(albumId)) !== null,
      }),
    }),
  );
  // Music re-grade (issue #41): re-parses stored track qualities across
  // the library. Admin-only with the same 202 + job-id trigger shape;
  // profile edits enqueue the same job best-effort (see the
  // quality-profiles service).
  app.use(
    `${API_PREFIX}/music`,
    requireAuthMiddleware,
    requireAdmin,
    musicRegradeRoutes({ triggerRegrade: createMusicRegradeTrigger(deps.enqueueJob) }),
  );
  // Music naming (issue #41): settings-level music configuration and its
  // preview — admin-only like the rest of the /music config surface.
  // Preview renders only; actual file renaming executes in M10.
  app.use(
    `${API_PREFIX}/music/naming`,
    requireAuthMiddleware,
    requireAdmin,
    musicNamingRoutes({
      service: createMusicNamingService({ store: createMusicNamingStore(deps.db) }),
    }),
  );
  // Movie metadata refresh (issue #36): same 202 + job-id trigger shape as
  // the TV refresh (#103), admin-only. Without a TMDB API key the endpoint
  // answers 503 instead of queueing a no-op.
  app.use(
    `${API_PREFIX}/movies`,
    requireAuthMiddleware,
    requireAdmin,
    moviesMetadataRefreshRoutes({
      triggerRefresh: createMoviesMetadataRefreshTrigger(deps.enqueueJob),
      providerConfigured: Boolean(deps.config.tmdbApiKey),
    }),
  );
  // Collection monitored toggle (issue #36): admin-only like the rest of the
  // movie config surface; the user-scoped collection read lives on the
  // module router (GET /api/v1/modules/movies/collections).
  app.use(
    `${API_PREFIX}/movies`,
    requireAuthMiddleware,
    requireAdmin,
    moviesCollectionRoutes({ store: createMovieCollectionAdminStore(deps.db) }),
  );
  // Movie quality profiles (issue #205; management was #37): one shared
  // factory serves every module — admin-only, the seeded default ("Any")
  // is protected from deletion; movie assignment lives under /movies with
  // the other movie config.
  const movieQualityProfiles = createQualityProfileModule(MOVIES_MODULE, {
    db: deps.db,
    // Profile edits, removals and movie reassignments sweep the library
    // (#37); same fixed dedupe id as the manual trigger.
    triggerRegrade: createMoviesRegradeTrigger(deps.enqueueJob),
  });
  app.use(
    `${API_PREFIX}/movies/quality-profiles`,
    requireAuthMiddleware,
    requireAdmin,
    movieQualityProfiles.managementRoutes,
  );
  app.use(
    `${API_PREFIX}/movies`,
    requireAuthMiddleware,
    requireAdmin,
    movieQualityProfiles.assignmentRoutes,
  );
  // Movie-library management (issue #38): the monitored toggle and the
  // manual identify flow — admin-only like the rest of the /movies config
  // surface; the user-scoped reads live on the module router
  // (GET /api/v1/modules/movies/library). Movies are flat: re-identifying a
  // matched movie replaces the match directly (no replace flag, contrast
  // the TV flow #123/#131), and the new match's metadata arrives on the
  // next metadata refresh — no automatic job fires here.
  app.use(
    `${API_PREFIX}/movies`,
    requireAuthMiddleware,
    requireAdmin,
    movieManagementRoutes({
      service: createMovieManagementService({ store: createMovieManagementStore(deps.db) }),
    }),
  );
  // Movie grabs (#145): the manual half of the movie acquisition chain —
  // the mirror of the TV mount (#29): admin-only, and the wanted-movie
  // sweep (#145) runs the same parameterized grab service worker-side.
  const grabMoviesDefaultsStore = createDownloadDefaultsStore(deps.db);
  const grabMovieStore = createMovieManagementStore(deps.db);
  app.use(
    `${API_PREFIX}/movies/grabs`,
    requireAuthMiddleware,
    requireAdmin,
    movieGrabRoutes({
      service: createGrabService({
        moduleId: 'movies',
        grabStore: createDownloadGrabStore(deps.db),
        clientService: createDownloadClientService({
          store: createDownloadClientStore(deps.db),
          credentialKey: deps.config.credentialKey,
          defaultsStore: grabMoviesDefaultsStore,
        }),
        defaultsStore: grabMoviesDefaultsStore,
        rootFolderStore: createRootFolderStore(deps.db),
        scopeExists: async (movieId) =>
          (await grabMovieStore.getMovie(movieId)) !== null,
      }),
    }),
  );
  // Movie re-grade (issue #37): re-parses stored movie qualities across
  // the library. Admin-only with the same 202 + job-id trigger shape;
  // profile edits enqueue the same job best-effort (see the
  // quality-profiles service).
  app.use(
    `${API_PREFIX}/movies`,
    requireAuthMiddleware,
    requireAdmin,
    moviesRegradeRoutes({ triggerRegrade: createMoviesRegradeTrigger(deps.enqueueJob) }),
  );
  // Movie naming (issue #37): settings-level movie configuration and its
  // preview — admin-only like the rest of the /movies config surface.
  // Preview renders only; actual file renaming executes in M10.
  app.use(
    `${API_PREFIX}/movies/naming`,
    requireAuthMiddleware,
    requireAdmin,
    movieNamingRoutes({
      service: createMovieNamingService({ store: createMovieNamingStore(deps.db) }),
    }),
  );
  // TV metadata refresh (issue #103): a whole-library metadata operation like
  // import, so admin-only with the same 202 + job-id trigger shape. Without
  // a TMDB API key the endpoint answers 503 instead of queueing a no-op.
  app.use(
    `${API_PREFIX}/tv`,
    requireAuthMiddleware,
    requireAdmin,
    tvMetadataRefreshRoutes({
      triggerRefresh: createTvMetadataRefreshTrigger(deps.enqueueJob),
      providerConfigured: Boolean(deps.config.tmdbApiKey),
    }),
  );
  // TV re-grade (issue #110): re-parses stored episode qualities across the
  // library. Admin-only with the same 202 + job-id trigger shape; profile
  // edits enqueue the same job best-effort (see quality-profiles service).
  app.use(
    `${API_PREFIX}/tv`,
    requireAuthMiddleware,
    requireAdmin,
    tvRegradeRoutes({ triggerRegrade: createTvRegradeTrigger(deps.enqueueJob) }),
  );
  // Root folders say where each module's content lives (issue #22) — likewise
  // admin-only infrastructure configuration. Saves verify the path exists and
  // is writable from the server container (issue #337).
  app.use(
    `${API_PREFIX}/root-folders`,
    requireAuthMiddleware,
    requireAdmin,
    rootFolderRoutes({
      service: createRootFolderService({
        store: createRootFolderStore(deps.db),
        probePath: createBoundedProbe(probeRootFolderPath),
      }),
    }),
  );
  // Quality profiles (issue #205; TV management was #109): one shared
  // factory serves every module — admin-only infrastructure configuration,
  // like root folders. The seeded default ("Any") is protected from
  // deletion; series assignment lives under /tv with the other TV config.
  const tvQualityProfiles = createQualityProfileModule(TV_MODULE, {
    db: deps.db,
    // Profile edits, removals and series reassignments sweep the library
    // (issue #110); same fixed dedupe id as the manual trigger.
    triggerRegrade: createTvRegradeTrigger(deps.enqueueJob),
  });
  app.use(
    `${API_PREFIX}/tv/quality-profiles`,
    requireAuthMiddleware,
    requireAdmin,
    tvQualityProfiles.managementRoutes,
  );
  app.use(
    `${API_PREFIX}/tv`,
    requireAuthMiddleware,
    requireAdmin,
    tvQualityProfiles.assignmentRoutes,
  );
  // Series-library management (issue #123): the monitored toggle and the
  // manual identify flow — admin-only like the rest of the /tv config
  // surface; the user-scoped reads live on the module router
  // (GET /api/v1/modules/tv/series). Identify reuses #107's conflict-checked
  // adoption; a newly identified series' episode data arrives on the next
  // metadata refresh — no automatic job fires here.
  app.use(
    `${API_PREFIX}/tv`,
    requireAuthMiddleware,
    requireAdmin,
    tvSeriesRoutes({
      service: createTvSeriesService({ store: createTvSeriesAdminStore(deps.db) }),
    }),
  );
  // TV grabs (#29): the manual half of the acquisition chain — push a
  // release from the series' release search into a download client, and
  // read the series' grab history. Admin-only like the rest of the /tv
  // mutation surface; the wanted-episode sweep (#29) runs the same grab
  // service worker-side, with the sweep's episode scope attached.
  const grabDefaultsStore = createDownloadDefaultsStore(deps.db);
  const grabTvSeriesStore = createTvSeriesAdminStore(deps.db);
  app.use(
    `${API_PREFIX}/tv/grabs`,
    requireAuthMiddleware,
    requireAdmin,
    tvGrabRoutes({
      service: createGrabService({
        moduleId: 'tv',
        grabStore: createDownloadGrabStore(deps.db),
        clientService: createDownloadClientService({
          store: createDownloadClientStore(deps.db),
          credentialKey: deps.config.credentialKey,
          defaultsStore: grabDefaultsStore,
        }),
        defaultsStore: grabDefaultsStore,
        rootFolderStore: createRootFolderStore(deps.db),
        scopeExists: async (seriesId) =>
          (await grabTvSeriesStore.getSeries(seriesId)) !== null,
      }),
    }),
  );
  // Episode naming (issue #111): settings-level TV configuration and its
  // preview — admin-only like the rest of the /tv config surface. Preview
  // renders only; actual file renaming executes in M10.
  app.use(
    `${API_PREFIX}/tv/naming`,
    requireAuthMiddleware,
    requireAdmin,
    episodeNamingRoutes({
      service: createEpisodeNamingService({ store: createEpisodeNamingStore(deps.db) }),
    }),
  );
  // Filename→series attribution opt-in (issue #98): import-time setting,
  // admin-only like the rest of the /tv config surface. The import worker
  // reads it when the job fires — changes apply to the next import.
  app.use(
    `${API_PREFIX}/tv/filename-attribution`,
    requireAuthMiddleware,
    requireAdmin,
    filenameAttributionRoutes({ store: createFilenameAttributionStore(deps.db) }),
  );
  // User management (issue #16): admin-only. Change-own-password lives under
  // /auth because it is available to every signed-in user.
  app.use(
    `${API_PREFIX}/users`,
    requireAuthMiddleware,
    requireAdmin,
    userRoutes({ service: userService, sessionStore: deps.store }),
  );
  for (const { id, router } of deps.registry.mounts(deps.moduleCtx)) {
    // Module data is user-scoped content; nothing under /modules is public.
    app.use(`${API_PREFIX}/modules/${id}`, requireAuthMiddleware, router);
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    const clientError = clientRequestError(error);
    if (!clientError) {
      deps.logger.error({ err: error }, 'Unhandled request error');
    }
    if (res.headersSent) return;
    if (clientError) {
      res.status(clientError.status).json({ error: clientError.code });
      return;
    }
    res.status(500).json({ error: 'internal_error' });
  });

  return app;
}

/**
 * Request-body mistakes body-parser tags with types of its own (issue
 * #291): malformed JSON and bodies over the express.json limit. They are
 * the client's error, not a server fault — answer with the matching status
 * and a static code instead of a 500, and keep them out of the error log:
 * request logging is mounted ahead of express.json, so pino-http's access
 * line already records the request and its status.
 */
function clientRequestError(error: unknown): { status: number; code: string } | null {
  const type = (error as { type?: unknown }).type;
  if (type === 'entity.parse.failed') return { status: 400, code: 'invalid_json' };
  if (type === 'entity.too.large') return { status: 413, code: 'payload_too_large' };
  return null;
}