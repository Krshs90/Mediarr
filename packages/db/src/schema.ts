import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  real,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

export const userRoleEnum = pgEnum('user_role', ['admin', 'user']);
export const mediaServerTypeEnum = pgEnum('media_server_type', ['plex', 'jellyfin']);
export const mediaLibrarySyncStateEnum = pgEnum('media_library_sync_state', [
  'idle',
  'syncing',
  'error',
]);
// Mirrors ROOT_FOLDER_MODULE from @mediarr/shared (issue #22); keep in sync.
export const rootFolderModuleEnum = pgEnum('root_folder_module', ['tv', 'movies', 'music', 'books']);
// Mirrors INDEXER_PROTOCOL from @mediarr/shared (issue #76; 'rss' added by
// M17 slice C, #243, 'scraper' by M17 slice D, #244); keep in sync.
export const indexerProtocolEnum = pgEnum('indexer_protocol', [
  'torznab',
  'newznab',
  'rss',
  'scraper',
]);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: userRoleEnum('role').notNull().default('user'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// API tokens for programmatic access (M16, issue #215): the bearer
// credentials agents (and the MCP endpoint) authenticate with. The plaintext
// is never stored — only its SHA-256 hex digest, the right tool for
// high-entropy machine secrets (bcrypt stays reserved for low-entropy human
// passwords). token_prefix is the token's first 8 characters, enough to tell
// tokens apart in listings without exposing them. Deleting a row is the
// revocation; the cascade removes tokens with their user. Tokens deliberately
// survive auth-epoch bumps (password/role changes): the service synthesizes
// each request's session from the live user row, so only revocation or user
// deletion ever ends a token.
export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    tokenPrefix: text('token_prefix').notNull(),
    // Throttled usage marker, updated when a request authenticates with the
    // token; null until first use.
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index().on(table.userId)],
);

// Populated in M2 (Plex & Jellyfin integration). Credentials are stored as
// AES-256-GCM ciphertext (base64, see apps/server/src/lib/crypto.ts).
export const mediaServers = pgTable('media_servers', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  type: mediaServerTypeEnum('type').notNull(),
  url: text('url').notNull(),
  credential: text('credential'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // Last health-check outcome (MEDIA_SERVER_HEALTH shape from @mediarr/shared),
  // null until the first check runs. Written by the media-server.health job.
  health: jsonb('health'),
});

// One row per library/section discovered on a media server (issue #20).
// contentType keeps the raw server value; moduleId is the mapped Mediarr
// module id ('tv', 'movies', ...) or null when no module matches.
export const mediaLibraries = pgTable(
  'media_libraries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mediaServerId: uuid('media_server_id')
      .notNull()
      .references(() => mediaServers.id, { onDelete: 'cascade' }),
    // Server-stable identifier: Plex section key / Jellyfin virtual-folder id.
    externalId: text('external_id').notNull(),
    contentType: text('content_type').notNull(),
    moduleId: text('module_id'),
    name: text('name').notNull(),
    // Jellyfin folder locations; null for Plex.
    path: text('path'),
    syncState: mediaLibrarySyncStateEnum('sync_state').notNull().default('idle'),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    // Static reason code only — never an upstream body or URL.
    lastError: text('last_error'),
    itemCount: integer('item_count').notNull().default(0),
  },
  (table) => [unique().on(table.mediaServerId, table.externalId)],
);

// Generic media items synced from media servers (issue #20). Typed per-module
// tables arrive with M3+; `details` holds the server-specific payload subset.
export const mediaItems = pgTable(
  'media_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mediaLibraryId: uuid('media_library_id')
      .notNull()
      .references(() => mediaLibraries.id, { onDelete: 'cascade' }),
    // Plex ratingKey / Jellyfin item id.
    externalId: text('external_id').notNull(),
    title: text('title').notNull(),
    sortTitle: text('sort_title'),
    contentType: text('content_type').notNull(),
    year: integer('year'),
    guid: text('guid'),
    thumbKey: text('thumb_key'),
    addedAt: timestamp('added_at', { withTimezone: true }),
    // Incremental-sync cursor source (server-side mtime).
    updatedAt: timestamp('updated_at', { withTimezone: true }),
    // Fingerprint of the server-observable listing fields (issue #97): the
    // change signal for servers that report no mtime (Jellyfin 12.x drops
    // DateModified). null for Plex and older rows.
    changeKey: text('change_key'),
    details: jsonb('details'),
  },
  (table) => [
    unique().on(table.mediaLibraryId, table.externalId),
    index().on(table.mediaLibraryId, table.updatedAt),
  ],
);

// Root folders: where each module's content lives (issue #22). The module
// enum mirrors ROOT_FOLDER_MODULE from @mediarr/shared; path is normalized
// and duplicates/overlaps are rejected at write time by the root-folder
// service, so the unique constraint alone suffices here.
export const rootFolders = pgTable('root_folders', {
  id: uuid('id').primaryKey().defaultRandom(),
  moduleId: rootFolderModuleEnum('module_id').notNull(),
  path: text('path').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// Quality profiles (issue #205; consolidates #109/#37/#41/#45): one shared
// table for every media module. `module` is the module-registry id
// ('tv'/'movies'/'music'/'books'), so a name may exist once per module —
// unique(module, name) replaces the old per-table unique(name). `qualities`
// is a jsonb allow-list shaped by the module's criteria schema in
// @mediarr/shared (QUALITY for tv/movies, MUSIC_QUALITY, BOOK_QUALITY) —
// the db package doesn't depend on shared, so the service layer enforces
// the shape. The per-module seeded defaults ("Any", created at startup by
// the server bootstrap) are protected from deletion and are the fallback
// whenever qualityProfileId is null or the referenced profile is deleted;
// the service keeps "at most one default per module".
export const qualityProfiles = pgTable(
  'quality_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    module: text('module').notNull(),
    name: text('name').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    qualities: jsonb('qualities').notNull(),
    upgradeAllowed: boolean('upgrade_allowed').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.module, table.name)],
);

// TV module library tables (issue #24). Series are the anchor; seasons and
// episodes hang off them. tmdbId is the provider key from the metadata
// integration (issue #23) and stays null until a series is matched; the
// unique index tolerates many nulls, so unmatched series coexist.
export const tvSeries = pgTable(
  'tv_series',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tmdbId: integer('tmdb_id'),
    title: text('title').notNull(),
    sortTitle: text('sort_title'),
    overview: text('overview'),
    posterUrl: text('poster_url'),
    firstAiredAt: timestamp('first_aired_at', { withTimezone: true }),
    network: text('network'),
    // Provider-defined series status ('continuing', 'ended', ...); kept as
    // free text so provider vocabularies don't force enum migrations.
    status: text('status'),
    monitored: boolean('monitored').notNull().default(true),
    // Series folder on disk; assigned later from the root-folder mapping
    // (issue #22). Null until the series has a home.
    path: text('path'),
    // Quality profile (issue #109, shared table #205); null → the module's
    // default profile. Deleting a profile nulls this (set null), falling
    // the series back to the default.
    qualityProfileId: uuid('quality_profile_id').references(() => qualityProfiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.tmdbId)],
);

// Season 0 is the specials season, matching Sonarr's convention.
export const tvSeasons = pgTable(
  'tv_seasons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    seriesId: uuid('series_id')
      .notNull()
      .references(() => tvSeries.id, { onDelete: 'cascade' }),
    seasonNumber: integer('season_number').notNull(),
  },
  (table) => [unique().on(table.seriesId, table.seasonNumber)],
);

// Episodes follow Sonarr's tracking model: air dates, per-episode file
// state, and a quality slot that stays null until quality profiles land
// (issue #27). episodeNumber is text because multi-episode rows use
// ranges ("5-6") and imported files can be ambiguous (issue #25).
export const tvEpisodes = pgTable(
  'tv_episodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    seasonId: uuid('season_id')
      .notNull()
      .references(() => tvSeasons.id, { onDelete: 'cascade' }),
    episodeNumber: text('episode_number').notNull(),
    title: text('title'),
    overview: text('overview'),
    airDate: timestamp('air_date', { withTimezone: true }),
    stillUrl: text('still_url'),
    // Provenance (issue #131): true only for rows the metadata-refresh
    // engine created from the provider. Set once at insert; the import
    // engine's upsert never touches it. A TMDB-id replacement purges
    // these rows while they still have no file.
    providerCreated: boolean('provider_created').notNull().default(false),
    monitored: boolean('monitored').notNull().default(true),
    // Set when the episode is matched to a synced media-server item
    // (issue #25); cleared again when the file goes away.
    mediaItemId: uuid('media_item_id').references(() => mediaItems.id, {
      onDelete: 'set null',
    }),
    filePath: text('file_path'),
    // Quality placeholder (jsonb) until issue #27 defines its shape.
    quality: jsonb('quality'),
    // Wanted-episode auto-search (#29): when the sweep last searched this
    // episode. Null means never searched — the sweep searches those first
    // and skips episodes searched within its cooldown, so a backlog of
    // unmatchable releases can't starve the rest of the queue.
    lastWantedSearchAt: timestamp('last_wanted_search_at', { withTimezone: true }),
  },
  (table) => [
    unique().on(table.seasonId, table.episodeNumber),
    // Calendar queries (#26) scan by air date.
    index().on(table.airDate),
    index().on(table.mediaItemId),
  ],
);

// TMDB collections (franchises) group movies (M5, issue #36). Rows are
// upserted by the movie metadata-refresh engine from TMDB movie details;
// unlike tv_series.tmdbId a collection always has a provider id, so the
// column is not-null-unique. The monitored flag is Radarr-parity basics:
// it describes the collection as a whole, not its members (#36).
export const movieCollections = pgTable('movie_collections', {
  id: uuid('id').primaryKey().defaultRandom(),
  tmdbId: integer('tmdb_id').notNull(),
  name: text('name').notNull(),
  monitored: boolean('monitored').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [unique().on(table.tmdbId)]);

// Movies module library table (M5, issue #35). Movies are flat — no
// season/episode hierarchy — so one row carries the provider key, the
// monitoring flag, and the file state that tv_episodes spreads across its
// rows. tmdbId is the provider key from the metadata integration (issue
// #34) and stays null until a movie is matched; the unique index tolerates
// many nulls, so unmatched movies coexist (same convention as tv_series).
export const movies = pgTable('movies', {
  id: uuid('id').primaryKey().defaultRandom(),
  tmdbId: integer('tmdb_id'),
  title: text('title').notNull(),
  sortTitle: text('sort_title'),
  overview: text('overview'),
  posterUrl: text('poster_url'),
  year: integer('year'),
  monitored: boolean('monitored').notNull().default(true),
  // Movie folder on disk; assigned later from the root-folder mapping
  // (issue #22). Null until the movie has a home.
  path: text('path'),
  // Quality profile (issue #37, shared table #205); null → the module's
  // default profile. Deleting a profile nulls this (set null), falling
  // the movie back to the default.
  qualityProfileId: uuid('quality_profile_id').references(() => qualityProfiles.id, {
    onDelete: 'set null',
  }),
  // Set when the movie is matched to a synced media-server item (issue
  // #144); cleared again when the file goes away.
  mediaItemId: uuid('media_item_id').references(() => mediaItems.id, {
    onDelete: 'set null',
  }),
  filePath: text('file_path'),
  // Franchise this movie belongs to (issue #36); null for stand-alone
  // movies. Deleting a collection unlinks its members (set null).
  collectionId: uuid('collection_id').references(() => movieCollections.id, {
    onDelete: 'set null',
  }),
  // Quality slot (jsonb) until movie quality profiles (issue #37) define
  // its shape — same convention as tv_episodes.quality.
  quality: jsonb('quality'),
  // Wanted-movie auto-search (#145): when the sweep last searched this
  // movie. Mirrors tv_episodes.last_wanted_search_at — null means never
  // searched; the sweep searches those first and skips movies searched
  // within its cooldown, so a backlog of unmatchable releases can't
  // starve the rest of the queue.
  lastWantedSearchAt: timestamp('last_wanted_search_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique().on(table.tmdbId),
  index().on(table.mediaItemId),
  index().on(table.collectionId),
]);

// Music module library tables (M6, issue #40). Lidarr-parity hierarchy:
// artists anchor albums, albums anchor tracks. MusicBrainz MBIDs are the
// provider keys from the metadata integration (#39) and stay null until a
// row is matched; the unique indexes tolerate many nulls, so unmatched
// rows coexist (same convention as tv_series.tmdbId / movies.tmdbId).
export const musicArtists = pgTable(
  'music_artists',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    artistMbid: text('artist_mbid'),
    name: text('name').notNull(),
    sortName: text('sort_name'),
    monitored: boolean('monitored').notNull().default(true),
    // Artist folder on disk; assigned later from the root-folder mapping
    // (issue #22). Null until the artist has a home.
    path: text('path'),
    // Quality profile (issue #41, shared table #205); null → the module's
    // default profile. Lidarr assigns profiles per artist, so the FK lives
    // here rather than on albums or tracks. Deleting a profile nulls this
    // (set null), falling the artist back to the default.
    qualityProfileId: uuid('quality_profile_id').references(() => qualityProfiles.id, {
      onDelete: 'set null',
    }),
    // Set when the artist is matched to a synced media-server item (issue
    // #172 — the musicartist container row the import engine links by path
    // prefix); cleared again when the item goes away, same convention as
    // music_albums.media_item_id (#160).
    mediaItemId: uuid('media_item_id').references(() => mediaItems.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.artistMbid), index().on(table.mediaItemId)],
);

export const musicAlbums = pgTable(
  'music_albums',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    artistId: uuid('artist_id')
      .notNull()
      .references(() => musicArtists.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    // MusicBrainz release MBID — the provider key (#39); null until matched.
    releaseMbid: text('release_mbid'),
    // MusicBrainz release-group MBID: groups the different editions
    // (deluxe, remaster, ...) of one album. Informational until the
    // metadata integration (#39) decides edition handling.
    releaseGroupId: text('release_group_id'),
    year: integer('year'),
    monitored: boolean('monitored').notNull().default(true),
    // Set when the album is matched to a synced media-server item
    // (issue #160); cleared again when the item goes away.
    mediaItemId: uuid('media_item_id').references(() => mediaItems.id, {
      onDelete: 'set null',
    }),
    // Quality slot (jsonb) until music quality profiles (issue #41)
    // define its shape — music grades on format/bitrate, not resolution,
    // same convention as tv_episodes.quality / movies.quality.
    quality: jsonb('quality'),
    // Wanted-album auto-search (#161): when the sweep last searched this
    // album. Mirrors movies.last_wanted_search_at (#145) — null means
    // never searched; the sweep searches those first and skips albums
    // searched within its cooldown, so a backlog of unmatchable releases
    // can't starve the rest of the queue.
    lastWantedSearchAt: timestamp('last_wanted_search_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique().on(table.releaseMbid),
    index().on(table.artistId),
    index().on(table.releaseGroupId),
    index().on(table.mediaItemId),
  ],
);

export const musicTracks = pgTable(
  'music_tracks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    albumId: uuid('album_id')
      .notNull()
      .references(() => musicAlbums.id, { onDelete: 'cascade' }),
    discNumber: integer('disc_number').notNull().default(1),
    // Null when tag parsing can't establish a position (lenient like
    // tv_episodes.episodeNumber); the unique index tolerates the nulls.
    trackNumber: integer('track_number'),
    title: text('title'),
    durationMs: integer('duration_ms'),
    // ISRC identifies the recording (#39/#160). Not unique: reissues and
    // dirty tag data repeat ISRCs, so dedup is the import engine's job.
    isrc: text('isrc'),
    // Set when the track file is matched to a synced media-server item
    // (issue #160); cleared again when the file goes away.
    mediaItemId: uuid('media_item_id').references(() => mediaItems.id, {
      onDelete: 'set null',
    }),
    filePath: text('file_path'),
    // Quality slot — same convention as music_albums.quality (issue #41).
    quality: jsonb('quality'),
  },
  (table) => [
    unique().on(table.albumId, table.discNumber, table.trackNumber),
    index().on(table.isrc),
    index().on(table.mediaItemId),
  ],
);

// Books module library tables (M7, issue #44). Readarr-parity hierarchy:
// authors anchor books, books anchor editions/files. OpenLibrary keys are
// the provider keys from the metadata integration (#43) and stay null
// until a row is matched; the unique indexes tolerate many nulls, so
// unmatched rows coexist (same convention as music_artists.artistMbid).
export const bookAuthors = pgTable(
  'book_authors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // OpenLibrary author key — the bare OLID (e.g. "OL1A") without the
    // "/authors/" URL prefix; null until matched (#43/#175).
    authorKey: text('author_key'),
    name: text('name').notNull(),
    sortName: text('sort_name'),
    monitored: boolean('monitored').notNull().default(true),
    // Author folder on disk; assigned later from the root-folder mapping
    // (issue #22). Null until the author has a home.
    path: text('path'),
    // Quality profile (issue #45, shared table #205); null → the module's
    // default profile. Readarr assigns profiles per author, so the FK lives
    // here rather than on books or editions. Deleting a profile nulls this
    // (set null), falling the author back to the default.
    qualityProfileId: uuid('quality_profile_id').references(() => qualityProfiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.authorKey)],
);

export const bookBooks = pgTable(
  'book_books',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    authorId: uuid('author_id')
      .notNull()
      .references(() => bookAuthors.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    // OpenLibrary work key (bare OLID ending in W); groups the editions
    // of one book. Null until matched (#43/#175).
    workKey: text('work_key'),
    year: integer('year'),
    monitored: boolean('monitored').notNull().default(true),
    // Wanted-book auto-search (#176): when the sweep last searched this
    // book. Mirrors music_albums.last_wanted_search_at (#161) — null means
    // never searched; the sweep searches those first and skips books
    // searched within its cooldown, so a backlog of unmatchable releases
    // can't starve the rest of the queue.
    lastWantedSearchAt: timestamp('last_wanted_search_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.workKey), index().on(table.authorId)],
);

export const bookEditions = pgTable(
  'book_editions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => bookBooks.id, { onDelete: 'cascade' }),
    // OpenLibrary edition key (bare OLID ending in M — the /books/
    // endpoint). Null until matched (#43/#175).
    editionKey: text('edition_key'),
    // ISBNs identifying the edition. Not unique: reprints and dirty data
    // repeat ISBNs, so dedup is the import engine's job (same rationale
    // as music_tracks.isrc).
    isbn10: text('isbn_10'),
    isbn13: text('isbn_13'),
    // File format ('epub', 'pdf', …); free text until book quality
    // profiles (issue #45) define the graded vocabulary.
    format: text('format'),
    // Set when the edition file is matched to a synced media-server item
    // (issue #175); cleared again when the item goes away.
    mediaItemId: uuid('media_item_id').references(() => mediaItems.id, {
      onDelete: 'set null',
    }),
    filePath: text('file_path'),
    // Quality placeholder (jsonb) until issue #45 defines its shape —
    // books grade on format, not resolution, same convention as
    // tv_episodes.quality / movies.quality / music_tracks.quality.
    quality: jsonb('quality'),
  },
  (table) => [
    unique().on(table.editionKey),
    index().on(table.bookId),
    index().on(table.isbn10),
    index().on(table.isbn13),
    index().on(table.mediaItemId),
  ],
);

// Indexers (M4, issue #76): Torznab/Newznab/RSS/scraper sources for the
// indexer search service (#78; the rss protocol arrived with M17 slice C,
// #243, the scraper protocol with M17 slice D, #244). The API key is
// AES-256-GCM ciphertext (see apps/server/src/lib/crypto.ts), null for
// public indexers that authenticate nothing (#238); `categories` is a
// jsonb array of Torznab/Newznab category ids — the db package doesn't
// depend on shared, so the service layer enforces the shape (same as
// quality_profiles). `definition` names the built-in scraper definition
// (#244) a scraper row searches; null for every other protocol.
export const indexers = pgTable(
  'indexers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    protocol: indexerProtocolEnum('protocol').notNull(),
    definition: text('definition'),
    baseUrl: text('base_url').notNull(),
    apiKey: text('api_key'),
    categories: jsonb('categories').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // Last health-check outcome (INDEXER_HEALTH shape from @mediarr/shared,
    // issue #79), null until the first check runs. Written by the
    // indexer.health job and the manual test route.
    health: jsonb('health'),
  },
  (table) => [unique().on(table.name)],
);

// Download clients (M10, issues #30/#31): torrent clients the modules grab
// through. Global infrastructure like media servers and indexers; the
// password is AES-256-GCM ciphertext (see apps/server/src/lib/crypto.ts),
// while the username — Transmission basic-auth or qBittorrent Web-API
// login — is not secret and stays plain text. The (username, password)
// pair is all-or-nothing — the service enforces it.
export const downloadClientTypeEnum = pgEnum('download_client_type', [
  'transmission',
  'qbittorrent',
]);

export const downloadClients = pgTable('download_clients', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
  type: downloadClientTypeEnum('type').notNull(),
  url: text('url').notNull(),
  username: text('username'),
  password: text('password'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // Last health-check outcome (DOWNLOAD_CLIENT_HEALTH shape from
  // @mediarr/shared), null until the first check runs.
  health: jsonb('health'),
  // Seed limits applied when a grab adds this client's torrents (#33);
  // null = no limit. Enforcement ships with the grab slices — the clients
  // differ in what they can apply per torrent.
  seedRatioLimit: real('seed_ratio_limit'),
  seedLimitMinutes: integer('seed_limit_minutes'),
  // Remote path mappings (#336): ordered client-path → server-path
  // prefix pairs the import pipeline applies when resolving a torrent's
  // save path; an empty list means client and server see the same paths.
  remotePathMappings: jsonb('remote_path_mappings').notNull().default(sql`'[]'::jsonb`),
});

// Download import tracking (M10, issue #32): one row per processed
// completed torrent — the pipeline's report surface. Failed imports carry
// a static reason code (DOWNLOAD_IMPORT_REASON in @mediarr/shared) as
// plain text, the same posture as media_libraries.last_error: the
// vocabulary can grow without an ALTER TYPE. moduleId reuses the
// root-folder module enum — it is the same four-module content domain —
// and stays null for torrents whose category maps to no module.
export const downloadImportStatusEnum = pgEnum('download_import_status', [
  'imported',
  'failed',
]);

export const downloadImports = pgTable(
  'download_imports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => downloadClients.id, { onDelete: 'cascade' }),
    /** Client-stable torrent identifier: the info hash. */
    torrentId: text('torrent_id').notNull(),
    /** The torrent's name at import time. */
    name: text('name').notNull(),
    moduleId: rootFolderModuleEnum('module_id'),
    status: downloadImportStatusEnum('status').notNull(),
    reason: text('reason'),
    filesImported: integer('files_imported').notNull().default(0),
    filesSkipped: integer('files_skipped').notNull().default(0),
    // Set when this torrent put files in the library, cleared once the
    // media-server scan for them is queued (#294). On the row so that a
    // sweep that stops half way still leaves its scans to the next one.
    scanPending: boolean('scan_pending').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  // One row per torrent per client: the unique pair is what makes the
  // sweep's "untracked torrents" filter race-free at the DB level.
  (table) => [unique().on(table.clientId, table.torrentId)],
);

// Grab records (M10, issue #29): one row per release pushed to a download
// client — the acquisition half's tracking surface, mirroring
// download_imports' posture (static reason codes as plain text, the
// vocabulary can grow without an ALTER TYPE). The import sweep stamps the
// status from its own outcome, so `sent` rows become `imported`/`failed`
// exactly once per torrent. `module_id` reuses the root-folder enum; the
// scope columns grow additively per module's grab slice (#29 shipped TV's
// series scope, #145 movies', #161 music's), and the service layer
// validates the scope per module. A movie or music grab's in-flight dedupe
// reads the row's own scope column — no mapping table (that stays TV-only,
// #29).
export const downloadGrabStatusEnum = pgEnum('download_grab_status', [
  'sent',
  'imported',
  'failed',
]);

export const downloadGrabs = pgTable(
  'download_grabs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    moduleId: rootFolderModuleEnum('module_id').notNull(),
    // The series the release was grabbed for. Nullable at the DB level so
    // the shared table can grow scope columns for other modules; the TV
    // grab service requires it. Deleting a series removes its grabs.
    seriesId: uuid('series_id').references(() => tvSeries.id, { onDelete: 'cascade' }),
    // The movie the release was grabbed for (#145). Nullable like the TV
    // scope column; the movies grab service requires it. Deleting a movie
    // removes its grabs.
    movieId: uuid('movie_id').references(() => movies.id, { onDelete: 'cascade' }),
    // The album the release was grabbed for (#161). Nullable like the TV
    // scope column; the music grab service requires it. Deleting an album
    // removes its grabs.
    albumId: uuid('album_id').references(() => musicAlbums.id, { onDelete: 'cascade' }),
    // The book the release was grabbed for (#176). Nullable like the TV
    // scope column; the books grab service requires it. Deleting a book
    // removes its grabs.
    bookId: uuid('book_id').references(() => bookBooks.id, { onDelete: 'cascade' }),
    // Release snapshot — indexer search results are not persisted, so the
    // grab row carries what the search produced at grab time.
    title: text('title').notNull(),
    downloadUrl: text('download_url').notNull(),
    guid: text('guid'),
    // Release size in bytes — bigint: releases routinely exceed 4 GiB,
    // which integer would overflow. Null when the feed reported none.
    size: bigint('size', { mode: 'number' }),
    seeders: integer('seeders'),
    /** The release's Torznab/Newznab category id, when the feed carried one. */
    category: integer('category'),
    clientId: uuid('client_id')
      .notNull()
      .references(() => downloadClients.id, { onDelete: 'cascade' }),
    // Client-stable torrent identifier once known: the add result, or a
    // magnet's xt= info hash. Null until the client reports it (qBittorrent
    // .torrent adds return no id up front); the import sweep's name-match
    // fallback backfills it.
    torrentId: text('torrent_id'),
    status: downloadGrabStatusEnum('status').notNull(),
    reason: text('reason'),
    // Import placement override (#32 deferred root-folder choice at grab
    // time to the grab pipelines): null → the sweep's earliest-root-folder
    // default. Deleting the root folder falls the grab back to the default.
    rootFolderId: uuid('root_folder_id').references(() => rootFolders.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // When the import sweep stamped the grab `imported` (#294): the wanted
    // sweeps' shield counts from here, not from createdAt — a download can
    // take days. Null until then.
    importedAt: timestamp('imported_at', { withTimezone: true }),
  },
  (table) => [
    index().on(table.seriesId),
    // The movies grab history + in-flight dedupe query by movie (#145).
    index().on(table.movieId),
    // The music grab history + in-flight dedupe query by album (#161).
    index().on(table.albumId),
    // The books grab history + in-flight dedupe query by book (#176).
    index().on(table.bookId),
    // The import sweep's attribution join.
    index().on(table.clientId, table.torrentId),
  ],
);

// Grab episode scope (#29): the wanted-episode sweep records which episodes
// a grab targets, so in-flight dedupe never re-searches them. Manual grabs
// carry no episode rows — the user picks the release, the import's filename
// attribution decides what landed.
export const downloadGrabEpisodes = pgTable(
  'download_grab_episodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    grabId: uuid('grab_id')
      .notNull()
      .references(() => downloadGrabs.id, { onDelete: 'cascade' }),
    episodeId: uuid('episode_id')
      .notNull()
      .references(() => tvEpisodes.id, { onDelete: 'cascade' }),
  },
  (table) => [
    unique().on(table.grabId, table.episodeId),
    // The in-flight dedupe queries by episode.
    index().on(table.episodeId),
  ],
);

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});