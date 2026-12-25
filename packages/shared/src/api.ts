import { z } from 'zod';

export const API_PREFIX = '/api/v1';
export const SESSION_COOKIE = 'mediarr_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

/**
 * The authenticated media-server artwork proxy path for a synced media item
 * (issue #172). The server registers the route; producers emit this URL on
 * DTOs so web and server can never drift on the route shape.
 */
export function mediaItemArtworkPath(mediaItemId: string): string {
  return `${API_PREFIX}/media-servers/items/${mediaItemId}/artwork`;
}

export const USER_ROLE = z.enum(['admin', 'user']);

export const HEALTH_RESPONSE = z.object({
  status: z.enum(['ok', 'degraded']),
  version: z.string(),
  uptimeSeconds: z.number(),
  checks: z.object({
    database: z.enum(['up', 'down']),
    redis: z.enum(['up', 'down']),
  }),
});
export type HealthResponse = z.infer<typeof HEALTH_RESPONSE>;

export const LOGIN_REQUEST = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(1024),
});
export type LoginRequest = z.infer<typeof LOGIN_REQUEST>;

export const USER_DTO = z.object({
  id: z.string(),
  username: z.string(),
  role: USER_ROLE,
  createdAt: z.string(),
});
export type UserDto = z.infer<typeof USER_DTO>;

/**
 * Change-own-password request (issue #16). newPassword meets the same
 * minimum as ADMIN_PASSWORD. On success every other session is invalidated;
 * the caller's own session is re-stamped and stays signed in.
 */
export const CHANGE_PASSWORD_REQUEST = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: z.string().min(8).max(1024),
});
export type ChangePasswordRequest = z.infer<typeof CHANGE_PASSWORD_REQUEST>;

/** Admin user-creation request (issue #16). */
export const CREATE_USER_REQUEST = z.object({
  username: z.string().min(3).max(64),
  password: z.string().min(8).max(1024),
  role: USER_ROLE,
});
export type CreateUserRequest = z.infer<typeof CREATE_USER_REQUEST>;

/** Admin role-change request (issue #16). */
export const CHANGE_ROLE_REQUEST = z.object({ role: USER_ROLE });
export type ChangeRoleRequest = z.infer<typeof CHANGE_ROLE_REQUEST>;

/**
 * API token for programmatic access (M16, issue #215) — the bearer
 * credential agents use for the MCP endpoint and the REST API. The
 * plaintext is returned exactly once at creation and never stored or shown
 * again; `tokenPrefix` is the token's first 8 characters (e.g. "mdr_x7Qa1B"),
 * enough to identify a token in listings without exposing it. Listings never
 * carry the hash.
 */
export const API_TOKEN_DTO = z.object({
  id: z.string(),
  userId: z.string(),
  name: z.string(),
  tokenPrefix: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type ApiTokenDto = z.infer<typeof API_TOKEN_DTO>;

/** API token creation request: name is the user-chosen label (issue #215). */
export const CREATE_API_TOKEN_REQUEST = z.object({
  name: z.string().trim().min(1).max(100),
});
export type CreateApiTokenRequest = z.infer<typeof CREATE_API_TOKEN_REQUEST>;

/** Creation response — `plaintext` appears here and nowhere else, ever. */
export const CREATE_API_TOKEN_RESPONSE = z.object({
  token: API_TOKEN_DTO,
  plaintext: z.string(),
});
export type CreateApiTokenResponse = z.infer<typeof CREATE_API_TOKEN_RESPONSE>;

/** Hard cap on tokens per user — bounds a runaway script's row creation. */
export const API_TOKEN_LIMIT_PER_USER = 25;

export const MODULE_DTO = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  path: z.string(),
});
export type ModuleDto = z.infer<typeof MODULE_DTO>;

/**
 * Module visibility (issue #166): the global hidden-module list — a
 * presentational preference stored server-side and applied to every user.
 * The request validates id shape, not registry membership — an id the
 * registry does not know stays a valid stored value (the web-only games
 * stub was hideable this way until #213 removed it).
 */
export const MODULE_ID_PATTERN = /^[a-z][a-z0-9-]*$/;
/** Bounds the stored list — one entry per module, with headroom for stubs. */
export const MODULE_VISIBILITY_LIMIT = 16;

export const MODULE_VISIBILITY_RESPONSE = z.object({
  hidden: z.array(z.string()),
});
export type ModuleVisibilityResponse = z.infer<typeof MODULE_VISIBILITY_RESPONSE>;

export const MODULE_VISIBILITY_REQUEST = z.object({
  hidden: z.array(z.string().regex(MODULE_ID_PATTERN)).max(MODULE_VISIBILITY_LIMIT),
});
export type ModuleVisibilityRequest = z.infer<typeof MODULE_VISIBILITY_REQUEST>;

export const MEDIA_SERVER_TYPE = z.enum(['plex', 'jellyfin']);
export type MediaServerType = z.infer<typeof MEDIA_SERVER_TYPE>;

/** `message` is always a static reason code, never a response body or URL. */
export const MEDIA_SERVER_TEST_RESULT = z.object({
  ok: z.boolean(),
  serverName: z.string().optional(),
  version: z.string().optional(),
  message: z.string().optional(),
});
export type MediaServerTestResult = z.infer<typeof MEDIA_SERVER_TEST_RESULT>;

/** The last probe outcome persisted for a server, stamped with when. */
export const MEDIA_SERVER_HEALTH = MEDIA_SERVER_TEST_RESULT.extend({
  checkedAt: z.string(),
});
export type MediaServerHealth = z.infer<typeof MEDIA_SERVER_HEALTH>;

/** Never carries the credential — only the fact that one is configured. */
export const MEDIA_SERVER_DTO = z.object({
  id: z.string(),
  name: z.string(),
  type: MEDIA_SERVER_TYPE,
  url: z.string(),
  createdAt: z.string(),
  /** Last health-check outcome, or null when never checked. */
  health: MEDIA_SERVER_HEALTH.nullable(),
});
export type MediaServerDto = z.infer<typeof MEDIA_SERVER_DTO>;

/**
 * Add/edit request. Plex requires `token` (X-Plex-Token). Jellyfin requires
 * either `token` (API key) or `username` + `password`, which the server
 * exchanges for an API token at save time — only the token is ever stored.
 * On edit, omitting all credential fields keeps the stored credential.
 */
export const MEDIA_SERVER_REQUEST = z.object({
  name: z.string().min(1).max(100),
  type: MEDIA_SERVER_TYPE,
  url: z.url(),
  token: z.string().min(1).max(4096).optional(),
  username: z.string().min(1).max(100).optional(),
  password: z.string().min(1).max(1024).optional(),
});
export type MediaServerRequest = z.infer<typeof MEDIA_SERVER_REQUEST>;

export const LIBRARY_SYNC_STATE = z.enum(['idle', 'syncing', 'error']);
export type LibrarySyncState = z.infer<typeof LIBRARY_SYNC_STATE>;

/** A library/section discovered on a media server (issue #20). */
export const MEDIA_LIBRARY_DTO = z.object({
  id: z.string(),
  mediaServerId: z.string(),
  externalId: z.string(),
  /** Raw server content type ('movie', 'show', 'movies', 'tvshows', ...). */
  contentType: z.string(),
  /** Mapped Mediarr module id; null when no module matches the content type. */
  moduleId: z.string().nullable(),
  name: z.string(),
  /** Jellyfin folder locations; null for Plex. */
  path: z.string().nullable(),
  syncState: LIBRARY_SYNC_STATE,
  lastSyncAt: z.string().nullable(),
  /** Static reason code; null when the last sync succeeded or never ran. */
  lastError: z.string().nullable(),
  itemCount: z.number(),
});
export type MediaLibraryDto = z.infer<typeof MEDIA_LIBRARY_DTO>;

/** A generic media item synced from a media server. */
export const MEDIA_ITEM_DTO = z.object({
  id: z.string(),
  mediaLibraryId: z.string(),
  externalId: z.string(),
  title: z.string(),
  sortTitle: z.string().nullable(),
  contentType: z.string(),
  year: z.number().nullable(),
  guid: z.string().nullable(),
  thumbKey: z.string().nullable(),
  addedAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type MediaItemDto = z.infer<typeof MEDIA_ITEM_DTO>;

/**
 * Response of a sync-trigger endpoint (issue #63). The id may belong to an
 * already-queued job: triggers for the same target deduplicate via BullMQ
 * jobIds, so the response is the id of the job that will run.
 */
export const SYNC_JOB_DTO = z.object({
  jobId: z.string(),
});
export type SyncJobDto = z.infer<typeof SYNC_JOB_DTO>;

/**
 * Modules that may own root folders (issue #22): the set the content-type
 * mapping produces. Not-yet-installed modules may also own one, so content
 * locations can be defined before the module ships.
 */
export const ROOT_FOLDER_MODULE = z.enum(['tv', 'movies', 'music', 'books']);
export type RootFolderModule = z.infer<typeof ROOT_FOLDER_MODULE>;

/**
 * A root folder: the directory where a module's content lives. The path is
 * normalized server-side (absolute, no "..", no trailing slash) and must not
 * duplicate or overlap another root folder — both are rejected at write time.
 */
export const ROOT_FOLDER_DTO = z.object({
  id: z.string(),
  moduleId: ROOT_FOLDER_MODULE,
  path: z.string(),
  createdAt: z.string(),
});
export type RootFolderDto = z.infer<typeof ROOT_FOLDER_DTO>;

/** Root-folder create/edit request; path shape is validated further server-side. */
export const ROOT_FOLDER_REQUEST = z.object({
  moduleId: ROOT_FOLDER_MODULE,
  path: z.string().min(1).max(4096),
});
export type RootFolderRequest = z.infer<typeof ROOT_FOLDER_REQUEST>;

/** A tracked series (issue #24). `tmdbId` stays null until the series is matched with the metadata provider (issue #23). */
export const TV_SERIES_DTO = z.object({
  id: z.string(),
  tmdbId: z.number().nullable(),
  title: z.string(),
  sortTitle: z.string().nullable(),
  overview: z.string().nullable(),
  posterUrl: z.string().nullable(),
  firstAiredAt: z.string().nullable(),
  /** Provider-defined, e.g. 'continuing' or 'ended'; null when unknown. */
  status: z.string().nullable(),
  network: z.string().nullable(),
  monitored: z.boolean(),
  /** Series folder on disk; null until a root folder assigns one. */
  path: z.string().nullable(),
  /** Quality profile (issue #109); null → the default profile. */
  qualityProfileId: z.string().nullable(),
  createdAt: z.string(),
});
export type TvSeriesDto = z.infer<typeof TV_SERIES_DTO>;

export const TV_SEASON_DTO = z.object({
  id: z.string(),
  seriesId: z.string(),
  /** 0 is the specials season. */
  seasonNumber: z.number(),
});
export type TvSeasonDto = z.infer<typeof TV_SEASON_DTO>;

export const TV_EPISODE_DTO = z.object({
  id: z.string(),
  seasonId: z.string(),
  /** Text because multi-episode rows use ranges ("5-6"). */
  episodeNumber: z.string(),
  title: z.string().nullable(),
  overview: z.string().nullable(),
  airDate: z.string().nullable(),
  stillUrl: z.string().nullable(),
  monitored: z.boolean(),
  /** Synced media-server item this episode is matched to, if any. */
  mediaItemId: z.string().nullable(),
  filePath: z.string().nullable(),
  /** Quality slot; shape lands with quality profiles (issue #27). */
  quality: z.unknown().nullable(),
});
export type TvEpisodeDto = z.infer<typeof TV_EPISODE_DTO>;

/**
 * Quality model (issue #109). A quality is a resolution/source pair; the
 * catalogs below are the static, code-managed vocabulary (no DB rows, no
 * definition CRUD — Sonarr's DB catalog exists mainly for user-defined
 * custom qualities, which Mediarr doesn't support yet). Array order is the
 * preference order, best first — grading (#110) compares against it.
 *
 * Declared before the DTOs that embed it — MOVIE_DTO below and the TV
 * calendar DTO further down — because zod schemas evaluate at module
 * load; a forward reference would throw a TDZ ReferenceError.
 */
export const QUALITY_RESOLUTIONS = ['2160p', '1080p', '720p', '576p', '480p'] as const;
export const QUALITY_SOURCES = ['bluray', 'web', 'hdtv', 'dvd'] as const;

export const QUALITY = z.object({
  resolution: z.enum(QUALITY_RESOLUTIONS),
  source: z.enum(QUALITY_SOURCES),
});
export type TvQuality = z.infer<typeof QUALITY>;

/** Every catalog combination, best first — the seeded "Any" profile's list. */
export function allQualities(): TvQuality[] {
  return QUALITY_RESOLUTIONS.flatMap((resolution) =>
    QUALITY_SOURCES.map((source) => ({ resolution, source })),
  );
}

/** The graded result stored in tv_episodes.quality (contract from #109). */
export const TV_EPISODE_QUALITY = QUALITY.extend({
  /** How the quality was determined; filename tokens for now (#110). */
  gradedFrom: z.literal('filename'),
});
export type TvEpisodeQuality = z.infer<typeof TV_EPISODE_QUALITY>;

/** The graded file quality stored in movies.quality (contract from #144). */
export const MOVIE_FILE_QUALITY = QUALITY.extend({
  /** How the quality was determined; filename tokens for now (#144). */
  gradedFrom: z.literal('filename'),
});
export type MovieFileQuality = z.infer<typeof MOVIE_FILE_QUALITY>;

/**
 * Music quality model (M6, issue #41) — format-based grading with NO
 * resolution concept, the music half of the quality vocabulary. Same
 * contract as the video catalog above (#109): static, code-managed
 * (no DB rows, no definition CRUD), array order is the preference order
 * best first, and grading compares against it. Lossless formats rank
 * above lossy ones; within lossy formats v1 ranks by FORMAT only —
 * bitrateKbps is recorded when explicitly parseable but is not a
 * ranking input (filenames rarely carry it, and a guess is never made).
 */
export const MUSIC_QUALITY_FORMATS = [
  'flac',
  'alac',
  'wav',
  'aiff',
  'mp3',
  'aac',
  'ogg',
  'opus',
] as const;

/** The formats treated as lossless — a ranking/UI label, never guessed for unknowns. */
export const MUSIC_LOSSLESS_FORMATS = ['flac', 'alac', 'wav', 'aiff'] as const;

export const MUSIC_QUALITY = z.object({
  format: z.enum(MUSIC_QUALITY_FORMATS),
});
export type MusicQuality = z.infer<typeof MUSIC_QUALITY>;

/** Every catalog format, best first — the seeded "Any" profile's list. */
export function allMusicQualities(): MusicQuality[] {
  return MUSIC_QUALITY_FORMATS.map((format) => ({ format }));
}

/** True for lossless formats; unknown formats are not lossless. */
export function isLosslessMusicFormat(format: string): boolean {
  return (MUSIC_LOSSLESS_FORMATS as readonly string[]).includes(format);
}

/** The graded file quality stored in music_tracks.quality (contract from #41). */
export const MUSIC_FILE_QUALITY = MUSIC_QUALITY.extend({
  /** Explicitly parsed bitrate in kbps; null when absent — never guessed. */
  bitrateKbps: z.number().int().positive().nullable(),
  /** How the quality was determined; filename extension for now (#41). */
  gradedFrom: z.literal('filename'),
});
export type MusicFileQuality = z.infer<typeof MUSIC_FILE_QUALITY>;

/**
 * A tracked movie (M5, issue #35). Movies are flat: the row carries the
 * provider key (null until matched, issue #34), the monitoring flag, and
 * the file state the TV module spreads across episode rows.
 */
export const MOVIE_DTO = z.object({
  id: z.string(),
  tmdbId: z.number().nullable(),
  title: z.string(),
  sortTitle: z.string().nullable(),
  overview: z.string().nullable(),
  posterUrl: z.string().nullable(),
  year: z.number().nullable(),
  monitored: z.boolean(),
  /** Movie folder on disk; null until a root folder assigns one. */
  path: z.string().nullable(),
  /** Quality profile (issue #37); null → the default profile. */
  qualityProfileId: z.string().nullable(),
  /** Synced media-server item this movie is matched to (issue #144), if any. */
  mediaItemId: z.string().nullable(),
  filePath: z.string().nullable(),
  /**
   * Graded file quality (MOVIE_FILE_QUALITY); null until a file is
   * imported (#144). Typed since #38: the slot's shape is the #37 contract,
   * and every producer parses it never-guessed before serializing.
   */
  quality: MOVIE_FILE_QUALITY.nullable(),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
});
export type MovieDto = z.infer<typeof MOVIE_DTO>;

/** A movie search hit from the metadata provider (issue #34). */
export const MOVIE_METADATA_SEARCH_HIT = z.object({
  tmdbId: z.number(),
  title: z.string(),
  overview: z.string().nullable(),
  posterUrl: z.string().nullable(),
  /** YYYY-MM-DD, or null when TMDB has no release date. */
  releaseDate: z.string().nullable(),
});
export type MovieMetadataSearchHit = z.infer<typeof MOVIE_METADATA_SEARCH_HIT>;

/** Franchise reference carried by a movie; collection grouping lands with issue #36. */
export const MOVIE_METADATA_COLLECTION_REF = z.object({
  tmdbId: z.number(),
  name: z.string(),
});
export type MovieMetadataCollectionRef = z.infer<typeof MOVIE_METADATA_COLLECTION_REF>;

/** Full movie details from the metadata provider (issue #34). */
export const MOVIE_METADATA = z.object({
  tmdbId: z.number(),
  title: z.string(),
  overview: z.string().nullable(),
  posterUrl: z.string().nullable(),
  backdropUrl: z.string().nullable(),
  /** YYYY-MM-DD, or null when TMDB has no release date. */
  releaseDate: z.string().nullable(),
  /** Runtime in minutes; null when TMDB reports none. */
  runtimeMinutes: z.number().nullable(),
  /** Genre names in TMDB order. */
  genres: z.array(z.string()),
  /** Franchise this movie belongs to; null for stand-alone movies. */
  collection: MOVIE_METADATA_COLLECTION_REF.nullable(),
});
export type MovieMetadata = z.infer<typeof MOVIE_METADATA>;

/**
 * Collection row as the admin toggle answers it (issue #36). The read view
 * carries the members on top of this summary (MOVIE_COLLECTION_DTO).
 */
export const MOVIE_COLLECTION_SUMMARY_DTO = z.object({
  id: z.string(),
  tmdbId: z.number(),
  name: z.string(),
  monitored: z.boolean(),
});
export type MovieCollectionSummaryDto = z.infer<typeof MOVIE_COLLECTION_SUMMARY_DTO>;

/** A member movie inside a collection view (issue #36) — identity plus the display and file state the UI needs. */
export const MOVIE_COLLECTION_MEMBER_DTO = z.object({
  id: z.string(),
  tmdbId: z.number().nullable(),
  title: z.string(),
  year: z.number().nullable(),
  posterUrl: z.string().nullable(),
  monitored: z.boolean(),
  filePath: z.string().nullable(),
});
export type MovieCollectionMemberDto = z.infer<typeof MOVIE_COLLECTION_MEMBER_DTO>;

/** A TMDB collection (franchise) with its member movies (issue #36). */
export const MOVIE_COLLECTION_DTO = MOVIE_COLLECTION_SUMMARY_DTO.extend({
  movies: z.array(MOVIE_COLLECTION_MEMBER_DTO),
});
export type MovieCollectionDto = z.infer<typeof MOVIE_COLLECTION_DTO>;

/** Collection-list response: every collection, members grouped under it. */
export const MOVIE_COLLECTIONS_RESPONSE_DTO = z.object({
  collections: z.array(MOVIE_COLLECTION_DTO),
});
export type MovieCollectionsResponse = z.infer<typeof MOVIE_COLLECTIONS_RESPONSE_DTO>;

/**
 * Missing-movie list (issue #36): monitored movies without a file — the
 * movie counterpart of the TV missing view (#102). Movies have no air
 * dates, so "missing" needs no temporal predicate; quality-based upgrade
 * candidates arrive with movie quality profiles (#37).
 */
export const MOVIE_MISSING_RESPONSE_DTO = z.object({
  movies: z.array(MOVIE_DTO),
});
export type MovieMissingResponse = z.infer<typeof MOVIE_MISSING_RESPONSE_DTO>;

/**
 * Wanted list (issue #37): the Radarr-parity pair — monitored movies with
 * no file at all (`missing`) plus movies whose graded file quality ranks
 * below their profile's cutoff (`upgradeCandidates`). Candidates come from
 * the stored filename grade, never guessed: ungraded movies are absent,
 * and the comparison is against the stored grade, not a re-verified file.
 */
export const MOVIE_WANTED_RESPONSE_DTO = z.object({
  missing: z.array(MOVIE_DTO),
  upgradeCandidates: z.array(MOVIE_DTO),
});
export type MovieWantedResponse = z.infer<typeof MOVIE_WANTED_RESPONSE_DTO>;

/** Admin collection monitored-toggle request (issue #36), mirrors SERIES_MONITORED_REQUEST. */
export const MOVIE_COLLECTION_MONITORED_REQUEST = z.object({
  monitored: z.boolean(),
});
export type MovieCollectionMonitoredRequest = z.infer<typeof MOVIE_COLLECTION_MONITORED_REQUEST>;

/** A series search hit from the metadata provider (issue #23). */
export const TV_METADATA_SEARCH_HIT = z.object({
  tmdbId: z.number(),
  title: z.string(),
  overview: z.string().nullable(),
  posterUrl: z.string().nullable(),
  /** YYYY-MM-DD, or null when TMDB has no first-air date. */
  firstAiredAt: z.string().nullable(),
});
export type TvMetadataSearchHit = z.infer<typeof TV_METADATA_SEARCH_HIT>;

export const TV_METADATA_SEASON_REF = z.object({
  seasonNumber: z.number(),
  episodeCount: z.number(),
});
export type TvMetadataSeasonRef = z.infer<typeof TV_METADATA_SEASON_REF>;

/** Full series details from the metadata provider (issue #23). */
export const TV_METADATA_SERIES = z.object({
  tmdbId: z.number(),
  title: z.string(),
  overview: z.string().nullable(),
  posterUrl: z.string().nullable(),
  firstAiredAt: z.string().nullable(),
  /** TMDB status string, e.g. 'Returning Series' or 'Ended'. */
  status: z.string().nullable(),
  /** First listed network name, when TMDB reports one. */
  network: z.string().nullable(),
  seasons: z.array(TV_METADATA_SEASON_REF),
});
export type TvMetadataSeries = z.infer<typeof TV_METADATA_SERIES>;

/** One episode within a season, from the metadata provider (issue #23). */
export const TV_METADATA_EPISODE = z.object({
  seasonNumber: z.number(),
  episodeNumber: z.number(),
  title: z.string().nullable(),
  overview: z.string().nullable(),
  /** YYYY-MM-DD, or null when unaired/unknown. */
  airDate: z.string().nullable(),
  stillUrl: z.string().nullable(),
});
export type TvMetadataEpisode = z.infer<typeof TV_METADATA_EPISODE>;

/**
 * One movie-library grid row (issue #38). Movies are flat, so the grid row
 * is the movie itself: identity, display state and the file state the card
 * renders. A null `tmdbId` is the needs-identify state the grid surfaces;
 * null profile id/name means the movie falls back to the default profile.
 */
export const MOVIE_LIBRARY_ITEM_DTO = z.object({
  id: z.string(),
  title: z.string(),
  /** Null until the movie is matched with the metadata provider. */
  tmdbId: z.number().nullable(),
  year: z.number().nullable(),
  posterUrl: z.string().nullable(),
  monitored: z.boolean(),
  /** Quality profile (issue #37); null → the default profile. */
  qualityProfileId: z.string().nullable(),
  /** Profile name for display; null when the movie falls back to the default. */
  qualityProfileName: z.string().nullable(),
  filePath: z.string().nullable(),
  /** Graded file quality (#37); null until the movie's file is graded. */
  quality: MOVIE_FILE_QUALITY.nullable(),
});
export type MovieLibraryItemDto = z.infer<typeof MOVIE_LIBRARY_ITEM_DTO>;

/** Movie library listing: every tracked movie, ordered by title. */
export const MOVIE_LIBRARY_LIST_RESPONSE_DTO = z.object({
  movies: z.array(MOVIE_LIBRARY_ITEM_DTO),
});
export type MovieLibraryListResponse = z.infer<typeof MOVIE_LIBRARY_LIST_RESPONSE_DTO>;

/**
 * Movie detail (issue #38): the full tracked row (MOVIE_DTO) plus the
 * display joins the detail page renders — the profile name for the badge
 * and the collection (franchise) name when the movie belongs to one.
 */
export const MOVIE_LIBRARY_DETAIL_DTO = MOVIE_DTO.extend({
  qualityProfileName: z.string().nullable(),
  collectionName: z.string().nullable(),
});
export type MovieLibraryDetailDto = z.infer<typeof MOVIE_LIBRARY_DETAIL_DTO>;

/** Admin movie monitored-toggle request (issue #38), mirrors SERIES_MONITORED_REQUEST. */
export const MOVIE_MONITORED_REQUEST = z.object({
  monitored: z.boolean(),
});
export type MovieMonitoredRequest = z.infer<typeof MOVIE_MONITORED_REQUEST>;

/**
 * Admin manual-identify request (issue #38): set this provider id for the
 * movie. Movies are flat — no provider-created children to purge — so
 * re-identifying a matched movie simply replaces the match and there is no
 * replace flag (contrast SERIES_TMDB_ID_REQUEST); a 409 tmdb_id_conflict
 * fires only when another movie already holds the id.
 */
export const MOVIE_TMDB_ID_REQUEST = z.object({
  tmdbId: z.number().int().positive().max(2_147_483_647),
});
export type MovieTmdbIdRequest = z.infer<typeof MOVIE_TMDB_ID_REQUEST>;

/**
 * One episode entry in a calendar window or the missing-episode list
 * (issue #102). Calendar and missing rows always carry an air date —
 * rows without one are neither upcoming nor "missing".
 */
export const TV_CALENDAR_EPISODE_DTO = z.object({
  episodeId: z.string(),
  seriesId: z.string(),
  seriesTitle: z.string(),
  seasonNumber: z.number(),
  /** Text because multi-episode rows use ranges ("5-6"). */
  episodeNumber: z.string(),
  title: z.string().nullable(),
  /** Full ISO-8601 timestamp. */
  airDate: z.string(),
  stillUrl: z.string().nullable(),
  monitored: z.boolean(),
  /** True when the episode is matched to a file on the media server. */
  hasFile: z.boolean(),
  /** Graded filename quality (#110) for badges; null when ungraded. */
  quality: TV_EPISODE_QUALITY.nullable(),
});
export type TvCalendarEpisodeDto = z.infer<typeof TV_CALENDAR_EPISODE_DTO>;

/** Calendar response: the validated request window plus its episodes. */
export const TV_CALENDAR_RESPONSE_DTO = z.object({
  /** Echo of the normalized window bounds, ISO-8601. */
  start: z.string(),
  end: z.string(),
  episodes: z.array(TV_CALENDAR_EPISODE_DTO),
});
export type TvCalendarResponse = z.infer<typeof TV_CALENDAR_RESPONSE_DTO>;

/** Missing-episode list: monitored episodes that aired without a file. */
export const TV_MISSING_RESPONSE_DTO = z.object({
  episodes: z.array(TV_CALENDAR_EPISODE_DTO),
});
export type TvMissingResponse = z.infer<typeof TV_MISSING_RESPONSE_DTO>;

/**
 * Per-series episode file stats (issue #123), derived with the same
 * predicates as the calendar/missing views: "aired" means an air date
 * strictly in the past, "withFile" means the episode is linked to a file.
 */
export const TV_SERIES_STATS_DTO = z.object({
  total: z.number(),
  aired: z.number(),
  withFile: z.number(),
});
export type TvSeriesStatsDto = z.infer<typeof TV_SERIES_STATS_DTO>;

/**
 * One series-library grid row (issue #123). A null `tmdbId` is the
 * needs-identify state the grid surfaces; null profile id/name means the
 * series falls back to the default quality profile.
 */
export const TV_SERIES_LIST_ITEM_DTO = z.object({
  id: z.string(),
  title: z.string(),
  /** Null until the series is matched with the metadata provider. */
  tmdbId: z.number().nullable(),
  monitored: z.boolean(),
  /** Quality profile (issue #109); null → the default profile. */
  qualityProfileId: z.string().nullable(),
  /** Profile name for display; null when the series falls back to the default. */
  qualityProfileName: z.string().nullable(),
  posterUrl: z.string().nullable(),
  /** Provider-defined, e.g. 'Returning Series'; null when unknown. */
  status: z.string().nullable(),
  network: z.string().nullable(),
  /** Full ISO-8601 timestamp; null when unknown. */
  firstAiredAt: z.string().nullable(),
  stats: TV_SERIES_STATS_DTO,
  /**
   * Representative quality for the grid badge (issue #124): the best
   * graded quality among episodes that have files, ranked by the #109
   * catalog order. Null when no file-bearing episode is graded.
   */
  bestQuality: TV_EPISODE_QUALITY.nullable(),
});
export type TvSeriesListItemDto = z.infer<typeof TV_SERIES_LIST_ITEM_DTO>;

/** Series library listing: every tracked series, ordered by title. */
export const TV_SERIES_LIST_RESPONSE_DTO = z.object({
  series: z.array(TV_SERIES_LIST_ITEM_DTO),
});
export type TvSeriesListResponse = z.infer<typeof TV_SERIES_LIST_RESPONSE_DTO>;

/**
 * One episode in a series detail (issue #123), following the calendar DTO's
 * conventions: ISO air dates, a derived `hasFile`, and the quality slot
 * parsed never-guessed (malformed jsonb reports null).
 */
export const TV_SERIES_DETAIL_EPISODE_DTO = z.object({
  episodeId: z.string(),
  seasonNumber: z.number(),
  /** Text because multi-episode rows use ranges ("5-6"). */
  episodeNumber: z.string(),
  title: z.string().nullable(),
  /** Full ISO-8601 timestamp; null when unaired/unknown. */
  airDate: z.string().nullable(),
  stillUrl: z.string().nullable(),
  /** True when the episode is matched to a file on the media server. */
  hasFile: z.boolean(),
  /** Graded filename quality (#110) for badges; null when ungraded. */
  quality: TV_EPISODE_QUALITY.nullable(),
});
export type TvSeriesDetailEpisodeDto = z.infer<typeof TV_SERIES_DETAIL_EPISODE_DTO>;

/** One season within a series detail, episodes in display order. */
export const TV_SERIES_DETAIL_SEASON_DTO = z.object({
  seasonNumber: z.number(),
  episodes: z.array(TV_SERIES_DETAIL_EPISODE_DTO),
});
export type TvSeriesDetailSeasonDto = z.infer<typeof TV_SERIES_DETAIL_SEASON_DTO>;

/**
 * Series detail (issue #123): the grid-row surface plus the overview/path
 * and the full seasons→episodes tree for the detail page.
 */
export const TV_SERIES_DETAIL_DTO = TV_SERIES_LIST_ITEM_DTO.extend({
  overview: z.string().nullable(),
  /** Series folder on disk; null until a root folder assigns one. */
  path: z.string().nullable(),
  seasons: z.array(TV_SERIES_DETAIL_SEASON_DTO),
});
export type TvSeriesDetailDto = z.infer<typeof TV_SERIES_DETAIL_DTO>;

/** Admin monitored-toggle request (issue #123). */
export const SERIES_MONITORED_REQUEST = z.object({
  monitored: z.boolean(),
});
export type SeriesMonitoredRequest = z.infer<typeof SERIES_MONITORED_REQUEST>;

/**
 * Admin manual-identify request (issue #123): adopt this provider id for
 * the series. The bound matches the integer column; conflicts are checked
 * against the library server-side. `replace` (issue #131) carries explicit
 * replacement intent: absent/false keeps the 409 already_matched default on
 * a matched series; true replaces the match, purging file-less
 * provider-created episodes and resetting provider-managed series metadata.
 */
export const SERIES_TMDB_ID_REQUEST = z.object({
  tmdbId: z.number().int().positive().max(2_147_483_647),
  replace: z.boolean().optional(),
});
export type SeriesTmdbIdRequest = z.infer<typeof SERIES_TMDB_ID_REQUEST>;

export const QUALITY_PROFILE_REQUEST = z.object({
  name: z.string().trim().min(1).max(100),
  /** Non-empty allow-list; duplicate resolution/source pairs are rejected. */
  qualities: z.array(QUALITY).min(1),
  upgradeAllowed: z.boolean(),
});
export type QualityProfileRequest = z.infer<typeof QUALITY_PROFILE_REQUEST>;

export const TV_QUALITY_PROFILE_DTO = z.object({
  id: z.string(),
  name: z.string(),
  /** The seeded default ("Any"); protected from deletion. */
  isDefault: z.boolean(),
  qualities: z.array(QUALITY),
  upgradeAllowed: z.boolean(),
  createdAt: z.string(),
});
export type TvQualityProfileDto = z.infer<typeof TV_QUALITY_PROFILE_DTO>;

/** Series→profile assignment; null resets the series to the default profile. */
export const SERIES_PROFILE_REQUEST = z.object({
  profileId: z.uuid().nullable(),
});
export type SeriesProfileRequest = z.infer<typeof SERIES_PROFILE_REQUEST>;

/**
 * Movie quality profile (issue #37) — the movie counterpart of the TV
 * profile (#109): same shape, separate table and seeded default. The
 * request body reuses QUALITY_PROFILE_REQUEST.
 */
export const MOVIE_QUALITY_PROFILE_DTO = z.object({
  id: z.string(),
  name: z.string(),
  /** The seeded default ("Any"); protected from deletion. */
  isDefault: z.boolean(),
  qualities: z.array(QUALITY),
  upgradeAllowed: z.boolean(),
  createdAt: z.string(),
});
export type MovieQualityProfileDto = z.infer<typeof MOVIE_QUALITY_PROFILE_DTO>;

/** Movie→profile assignment; null resets the movie to the default profile. */
export const MOVIE_PROFILE_REQUEST = z.object({
  profileId: z.uuid().nullable(),
});
export type MovieProfileRequest = z.infer<typeof MOVIE_PROFILE_REQUEST>;

/**
 * Music quality profile (M6, issue #41) — the music counterpart of the
 * movie profile (#37) on a parallel table: a format allow-list instead
 * of resolution/source, same preference-order and cutoff semantics.
 */
export const MUSIC_QUALITY_PROFILE_REQUEST = z.object({
  name: z.string().trim().min(1).max(100),
  /** Non-empty allow-list; duplicate formats are rejected. */
  qualities: z.array(MUSIC_QUALITY).min(1),
  upgradeAllowed: z.boolean(),
});
export type MusicQualityProfileRequest = z.infer<typeof MUSIC_QUALITY_PROFILE_REQUEST>;

export const MUSIC_QUALITY_PROFILE_DTO = z.object({
  id: z.string(),
  name: z.string(),
  /** The seeded default ("Any"); protected from deletion. */
  isDefault: z.boolean(),
  qualities: z.array(MUSIC_QUALITY),
  upgradeAllowed: z.boolean(),
  createdAt: z.string(),
});
export type MusicQualityProfileDto = z.infer<typeof MUSIC_QUALITY_PROFILE_DTO>;

/**
 * Artist→profile assignment; null resets the artist to the default
 * profile. Lidarr assigns quality profiles per artist (an artist's whole
 * library shares one profile), so the music assignment lives on the
 * artist — unlike movies, where it lives on the movie.
 */
export const MUSIC_PROFILE_REQUEST = z.object({
  profileId: z.uuid().nullable(),
});
export type MusicProfileRequest = z.infer<typeof MUSIC_PROFILE_REQUEST>;

/**
 * Admin monitored-toggle request for artists and albums (issue #42) — the
 * music counterpart of MOVIE_MONITORED_REQUEST, one shape serving both
 * entities (Lidarr monitors at both levels).
 */
export const MUSIC_MONITORED_REQUEST = z.object({
  monitored: z.boolean(),
});
export type MusicMonitoredRequest = z.infer<typeof MUSIC_MONITORED_REQUEST>;

/**
 * Episode naming (issue #111). One global format template renders the
 * target filename for tracked episodes; the placeholder vocabulary below
 * is the contract — the format validator rejects any `{...}` token not
 * in it, and the TV module's pure renderer implements the semantics.
 * Config + preview only: actual file renaming is M10.
 */
export const EPISODE_NAMING_PLACEHOLDERS = [
  '{series}',
  '{season:00}',
  '{episode:00}',
  '{simple title}',
] as const;

/** Sonarr-like default; reads fall back to it until the first PUT stores one. */
export const EPISODE_NAMING_DEFAULT_FORMAT =
  '{series} - S{season:00}E{episode:00} - {simple title}';

export const EPISODE_NAMING_FORMAT_MAX_LENGTH = 200;

/** Shared parse result for the per-module naming-format validators (#111, #37). */
type NamingFormatParse =
  | { ok: true; format: string }
  | {
      ok: false;
      reason: 'empty' | 'too_long' | 'unknown_placeholder';
      /** Offending tokens when the reason is unknown_placeholder, deduped. */
      unknown?: string[];
    };

/**
 * Pure format validation: non-empty, length-bounded, and every `{...}`
 * token in the given placeholder vocabulary. Tokenization mirrors the
 * modules' renderers exactly — each `{` … next `}` span is one token
 * candidate, so what validates is what renders; unpaired braces are
 * literal text and allowed. The unknown list is bounded by the length
 * cap and holds only user-typed `{...}` fragments — never paths or
 * secrets.
 */
function parseNamingFormat(
  value: unknown,
  known: readonly string[],
  maxLength: number,
): NamingFormatParse {
  if (typeof value !== 'string') {
    return { ok: false, reason: 'empty' };
  }
  const format = value.trim();
  if (format === '') {
    return { ok: false, reason: 'empty' };
  }
  if (format.length > maxLength) {
    return { ok: false, reason: 'too_long' };
  }
  const unknown: string[] = [];
  let cursor = 0;
  for (;;) {
    const open = format.indexOf('{', cursor);
    if (open === -1) {
      break;
    }
    const close = format.indexOf('}', open);
    if (close === -1) {
      // Unpaired brace: literal text to the end.
      break;
    }
    const token = format.slice(open, close + 1);
    if (!known.includes(token) && !unknown.includes(token)) {
      unknown.push(token);
    }
    cursor = close + 1;
  }
  if (unknown.length > 0) {
    return { ok: false, reason: 'unknown_placeholder', unknown };
  }
  return { ok: true, format };
}

export type EpisodeNamingFormatParse = NamingFormatParse;

export function parseEpisodeNamingFormat(value: unknown): EpisodeNamingFormatParse {
  return parseNamingFormat(value, EPISODE_NAMING_PLACEHOLDERS, EPISODE_NAMING_FORMAT_MAX_LENGTH);
}

export const EPISODE_NAMING_REQUEST = z.object({
  format: z.string().trim().min(1),
});
export type EpisodeNamingRequest = z.infer<typeof EPISODE_NAMING_REQUEST>;

export const EPISODE_NAMING_DTO = z.object({
  format: z.string(),
});
export type EpisodeNamingDto = z.infer<typeof EPISODE_NAMING_DTO>;

export const EPISODE_NAMING_PREVIEW_REQUEST = z.object({
  episodeId: z.uuid(),
  /**
   * Optional format override so the settings UI can preview an
   * in-progress edit live (issue #112); the service validates it exactly
   * like a stored format. Omitted → the stored format renders.
   */
  format: z.string().optional(),
});
export type EpisodeNamingPreviewRequest = z.infer<typeof EPISODE_NAMING_PREVIEW_REQUEST>;

/**
 * Preview render of a tracked episode. `path` is the full target path
 * when the series has a folder assigned, null otherwise — an unassigned
 * series previews as the bare filename with no directory.
 */
export const EPISODE_NAMING_PREVIEW_DTO = z.object({
  episodeId: z.string(),
  fileName: z.string(),
  path: z.string().nullable(),
});
export type EpisodeNamingPreviewDto = z.infer<typeof EPISODE_NAMING_PREVIEW_DTO>;

/**
 * Movie naming (issue #37). One global format template renders the target
 * filename for tracked movies; the vocabulary mirrors the episode one with
 * movie data. Config + preview only: actual file renaming is M10.
 */
export const MOVIE_NAMING_PLACEHOLDERS = ['{movie}', '{year}'] as const;

/** Radarr-like default; reads fall back to it until the first PUT stores one. */
export const MOVIE_NAMING_DEFAULT_FORMAT = '{movie} ({year})';

export const MOVIE_NAMING_FORMAT_MAX_LENGTH = 200;

export type MovieNamingFormatParse = NamingFormatParse;

export function parseMovieNamingFormat(value: unknown): MovieNamingFormatParse {
  return parseNamingFormat(value, MOVIE_NAMING_PLACEHOLDERS, MOVIE_NAMING_FORMAT_MAX_LENGTH);
}

export const MOVIE_NAMING_REQUEST = z.object({
  format: z.string().trim().min(1),
});
export type MovieNamingRequest = z.infer<typeof MOVIE_NAMING_REQUEST>;

export const MOVIE_NAMING_DTO = z.object({
  format: z.string(),
});
export type MovieNamingDto = z.infer<typeof MOVIE_NAMING_DTO>;

export const MOVIE_NAMING_PREVIEW_REQUEST = z.object({
  movieId: z.uuid(),
  /**
   * Optional format override so the settings UI can preview an
   * in-progress edit live (mirrors issue #112 for episodes); the service
   * validates it exactly like a stored format. Omitted → the stored
   * format renders.
   */
  format: z.string().optional(),
});
export type MovieNamingPreviewRequest = z.infer<typeof MOVIE_NAMING_PREVIEW_REQUEST>;

/**
 * Preview render of a tracked movie. `path` is the full target path when
 * the movie has a folder assigned, null otherwise — an unassigned movie
 * previews as the bare filename with no directory.
 */
export const MOVIE_NAMING_PREVIEW_DTO = z.object({
  movieId: z.string(),
  fileName: z.string(),
  path: z.string().nullable(),
});
export type MovieNamingPreviewDto = z.infer<typeof MOVIE_NAMING_PREVIEW_DTO>;

/**
 * Music naming (M6, issue #41). One global format template renders the
 * target track filename; the vocabulary mirrors the episode/movie ones
 * with music data. Config + preview only: actual file renaming is M10 —
 * and so is inserting the album-directory level a real layout needs
 * (the preview shows the artist folder, like the other modules show the
 * entity folder).
 */
export const MUSIC_NAMING_PLACEHOLDERS = [
  '{artist}',
  '{album}',
  '{year}',
  '{track:00}',
  '{title}',
] as const;

/** Kodi-library-like default; reads fall back to it until the first PUT stores one. */
export const MUSIC_NAMING_DEFAULT_FORMAT = '{artist} - {album} - {track:00} - {title}';

export const MUSIC_NAMING_FORMAT_MAX_LENGTH = 200;

export type MusicNamingFormatParse = NamingFormatParse;

export function parseMusicNamingFormat(value: unknown): MusicNamingFormatParse {
  return parseNamingFormat(value, MUSIC_NAMING_PLACEHOLDERS, MUSIC_NAMING_FORMAT_MAX_LENGTH);
}

export const MUSIC_NAMING_REQUEST = z.object({
  format: z.string().trim().min(1),
});
export type MusicNamingRequest = z.infer<typeof MUSIC_NAMING_REQUEST>;

export const MUSIC_NAMING_DTO = z.object({
  format: z.string(),
});
export type MusicNamingDto = z.infer<typeof MUSIC_NAMING_DTO>;

export const MUSIC_NAMING_PREVIEW_REQUEST = z.object({
  trackId: z.uuid(),
  /**
   * Optional format override so the settings UI can preview an
   * in-progress edit live (mirrors issues #112/#37); the service
   * validates it exactly like a stored format. Omitted → the stored
   * format renders.
   */
  format: z.string().optional(),
});
export type MusicNamingPreviewRequest = z.infer<typeof MUSIC_NAMING_PREVIEW_REQUEST>;

/**
 * Preview render of a tracked track. `path` is the artist folder prefix
 * when the artist has one assigned, null otherwise — an unassigned artist
 * previews as the bare filename with no directory.
 */
export const MUSIC_NAMING_PREVIEW_DTO = z.object({
  trackId: z.string(),
  fileName: z.string(),
  path: z.string().nullable(),
});
export type MusicNamingPreviewDto = z.infer<typeof MUSIC_NAMING_PREVIEW_DTO>;

/**
 * Filename→series attribution opt-in (issue #98): when a media-server
 * episode item carries no parent series, derive the series title from
 * the filename prefix before the episode token. Default off — without
 * it the import behaves exactly as before. Stored in the generic
 * settings table under `tv.filename-series-attribution`.
 */
export const TV_FILENAME_ATTRIBUTION_REQUEST = z.object({
  enabled: z.boolean(),
});
export type TvFilenameAttributionRequest = z.infer<typeof TV_FILENAME_ATTRIBUTION_REQUEST>;

export const TV_FILENAME_ATTRIBUTION_DTO = z.object({
  enabled: z.boolean(),
});
export type TvFilenameAttributionDto = z.infer<typeof TV_FILENAME_ATTRIBUTION_DTO>;

/**
 * Indexer protocols (issue #76). Torznab serves torrent indexers, Newznab
 * serves usenet; both answer the same `api?t=query` XML shape over HTTP,
 * which the protocol clients (#77) implement. RSS (M17 slice C, #243) adds
 * native public-tracker feeds: plain RSS 2.0 fetched as-is — no api?t=
 * wire core — parsed and title-filtered client-side. Scraper (M17 slice D,
 * #244) adds definition-driven search for HTML/JSON sites — the shape that
 * used to require per-site Jackett/Prowlarr definitions — behind one
 * provider, with the definitions code-owned and curated.
 */
export const INDEXER_PROTOCOL = z.enum(['torznab', 'newznab', 'rss', 'scraper']);
export type IndexerProtocol = z.infer<typeof INDEXER_PROTOCOL>;

/**
 * One health-probe outcome (issue #79). `message` is always a static reason
 * code (an IndexerClientError code), never a response body or URL.
 */
export const INDEXER_TEST_RESULT = z.object({
  ok: z.boolean(),
  /** Indexer name at probe time; present on healthy probes only. */
  name: z.string().optional(),
  message: z.string().optional(),
});
export type IndexerTestResult = z.infer<typeof INDEXER_TEST_RESULT>;

/** The last probe outcome persisted for an indexer, stamped with when. */
export const INDEXER_HEALTH = INDEXER_TEST_RESULT.extend({
  checkedAt: z.string(),
});
export type IndexerHealth = z.infer<typeof INDEXER_HEALTH>;

/**
 * An indexer configuration (issue #76). Never carries the API key — the
 * search service (#78) decrypts it server-side, and the settings UI (#80)
 * only needs the configuration.
 */
export const INDEXER_DTO = z.object({
  id: z.string(),
  name: z.string(),
  protocol: INDEXER_PROTOCOL,
  /**
   * Built-in scraper definition id (M17 slice D, #244) — scraper rows
   * carry one; every other protocol carries null. The definition selects
   * the site, its search-URL template and its row/field mappings.
   */
  definition: z.string().nullable(),
  baseUrl: z.string(),
  /**
   * Category ids this indexer contributes to searches (the
   * Torznab/Newznab vocabulary); rss feed indexers are not category-aware
   * (#243) and always carry none.
   */
  categories: z.array(z.number().int().positive()),
  enabled: z.boolean(),
  createdAt: z.string(),
  /** Last health-check outcome (issue #79), or null when never checked. */
  health: INDEXER_HEALTH.nullable(),
});
export type IndexerDto = z.infer<typeof INDEXER_DTO>;

/**
 * Indexer create/edit request. The base URL must be a plain http(s) URL
 * without userinfo or fragment; query parameters are allowed for rss only
 * (#243 — public feed URLs commonly carry them, e.g. category feeds) and
 * stay refused for torznab/newznab, whose clients append the api path.
 * `apiKey` is optional: public indexers that authenticate nothing are
 * stored and queried keyless (#238) — the slot generalizes to "protocol
 * secret", unused by public rss feeds (#243); on edit, omitting it keeps
 * the stored key. PUT is a full replace: omitted categories/enabled fall
 * back to their defaults ([] / true). `definition` is required for
 * scraper rows — a built-in definition id (#244) — and refused on every
 * other protocol.
 */
export const INDEXER_REQUEST = z.object({
  name: z.string().trim().min(1).max(100),
  protocol: INDEXER_PROTOCOL,
  /** Built-in scraper definition id (#244); required for scraper, refused otherwise. */
  definition: z.string().trim().min(1).max(64).optional(),
  baseUrl: z.url(),
  apiKey: z.string().min(1).max(4096).optional(),
  categories: z.array(z.number().int().positive()).default([]),
  enabled: z.boolean().default(true),
});
export type IndexerRequest = z.infer<typeof INDEXER_REQUEST>;

/**
 * A built-in scraper definition summary (M17 slice D, #244) — what the
 * settings UI lists when configuring a scraper indexer. Definitions are
 * code-owned and curated (never user-authored): the summary carries the
 * id, the display name, the response format and the canonical site URL
 * that seeds the base-URL field.
 */
export const INDEXER_DEFINITION_DTO = z.object({
  id: z.string(),
  displayName: z.string(),
  format: z.enum(['html', 'json']),
  defaultBaseUrl: z.string(),
  /**
   * The site is known to throw Cloudflare challenges at non-browser
   * clients (M17 slice E, #245) — the settings UI marks it as needing the
   * FlareSolverr solver. Omitted when the definition needs none.
   */
  needsSolver: z.boolean().optional(),
  /**
   * The definition's per-media-type category mapping (M17 slice F, #246):
   * the media-type key maps to the site's own category value its search
   * URL carries for that type. The settings UI shows it read-only — the
   * mapping is code-owned, never user-authored. Omitted when the
   * definition maps none.
   */
  categories: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
export type IndexerDefinitionDto = z.infer<typeof INDEXER_DEFINITION_DTO>;

/**
 * The FlareSolverr solver settings (M17 slice E, #245): the optional
 * self-hosted container that solves Cloudflare challenges for protected
 * indexers. A null url disables the solver — every request then stays
 * direct, exactly as without the feature.
 */
export const INDEXER_SOLVER_DTO = z.object({
  /** The solver base URL; null = the solver is disabled. */
  url: z.string().nullable(),
});
export type IndexerSolverDto = z.infer<typeof INDEXER_SOLVER_DTO>;

export const INDEXER_SOLVER_REQUEST = z.object({
  /** The new solver base URL; null disables the solver. */
  url: z.url().nullable(),
});
export type IndexerSolverRequest = z.infer<typeof INDEXER_SOLVER_REQUEST>;

/**
 * One normalized release from an indexer search (issue #77). Torznab and
 * Newznab feeds parse into this shape; fields a feed doesn't carry are
 * null rather than guessed. The M4 search service (#78) aggregates these
 * across configured indexers.
 */
export const INDEXER_RELEASE = z.object({
  title: z.string(),
  /** Bytes; null when the feed reports no size. */
  size: z.number().int().nonnegative().nullable(),
  /** Torrent feeds only; null for Newznab or feeds without the attribute. */
  seeders: z.number().int().nonnegative().nullable(),
  leechers: z.number().int().nonnegative().nullable(),
  /** Grabbable link: enclosure .torrent/.nzb URL, magnet, or comments page
   * (Torznab/Newznab); rss items resolve to an enclosure or magnet (#243). */
  downloadUrl: z.string(),
  /** Feed guid — info-hash reference or NZB message id; null when absent. */
  guid: z.string().nullable(),
  /** Category id when the feed carries one; null when the item has none. */
  category: z.number().int().nonnegative().nullable(),
});
export type IndexerRelease = z.infer<typeof INDEXER_RELEASE>;

/**
 * Per-media-type category mapping for indexer searches (issue #78). Values
 * follow the standard Newznab/Torznab category scheme — the two public
 * references agree: 5000 TV root + 5030 TV/SD + 5040 TV/HD for the TV
 * module, 2000 Movies root + 2040 Movies/HD + 2050 Movies/Blu-Ray for
 * movies (issue #38), 3000 Audio root + 3010 Audio/MP3 + 3040
 * Audio/Lossless for music (issue #42), 7000 Books root + 7020 Books/EBook
 * for books (issue #46) — the root plus the categories covering the modern
 * quality catalog. The search service intersects these with each indexer's
 * configured categories; an indexer whose configuration doesn't overlap
 * carries no such content and is skipped. Both references place the ebook
 * block at 7020 — the older mirror labels the 7000 block "Other" where the
 * Torznab 1.3 spec names it "Books"; the ids are identical either way.
 * Mags (7010) and Comics (7030) share the books block but are content
 * types the module doesn't track; games join with their module (M15);
 * music audiobooks (3030) stay out until M11. The map gates category-aware
 * indexers only: rss feed providers are not category-aware (#243) and the
 * intersection never skips them.
 */
export const INDEXER_MEDIA_TYPE_CATEGORIES: Record<string, number[]> = {
  tv: [5000, 5030, 5040],
  movies: [2000, 2040, 2050],
  music: [3000, 3010, 3040],
  books: [7000, 7020],
};

export const INDEXER_SEARCH_REQUEST = z.object({
  query: z.string().trim().min(1).max(200),
  /** Media module id the search is for ('tv', …); must exist in the map. */
  mediaType: z.string().min(1).max(32),
  limit: z.number().int().positive().max(100).optional(),
});
export type IndexerSearchRequest = z.infer<typeof INDEXER_SEARCH_REQUEST>;

/** One indexer's search failure — a static reason code from the protocol clients. */
export const INDEXER_SEARCH_ERROR = z.object({
  indexerId: z.string(),
  code: z.string(),
});
export type IndexerSearchError = z.infer<typeof INDEXER_SEARCH_ERROR>;

/**
 * Download clients (M10, issues #30/#31): torrent clients modules grab
 * through. Global infrastructure like media servers and indexers — top-level
 * routes, credentials encrypted at rest.
 */
export const DOWNLOAD_CLIENT_TYPE = z.enum(['transmission', 'qbittorrent']);
export type DownloadClientType = z.infer<typeof DOWNLOAD_CLIENT_TYPE>;

/**
 * One health-probe outcome. `message` is always a static reason code
 * (unreachable, timeout, unauthorized, unexpected_status_<n>, rpc_error),
 * never a response body or URL.
 */
export const DOWNLOAD_CLIENT_TEST_RESULT = z.object({
  ok: z.boolean(),
  /** Client software version at probe time; present on healthy probes only. */
  version: z.string().optional(),
  message: z.string().optional(),
});
export type DownloadClientTestResult = z.infer<typeof DOWNLOAD_CLIENT_TEST_RESULT>;

/** The last probe outcome persisted for a client, stamped with when. */
export const DOWNLOAD_CLIENT_HEALTH = DOWNLOAD_CLIENT_TEST_RESULT.extend({
  checkedAt: z.string(),
});
export type DownloadClientHealth = z.infer<typeof DOWNLOAD_CLIENT_HEALTH>;

/**
 * One remote path mapping (#336): a path prefix as the download client
 * reports it, and the path prefix the Mediarr server sees the same files
 * under. The import pipeline resolves a torrent's save path through these
 * (longest matching prefix wins) before any filesystem operation; a
 * client with no mappings is assumed to share paths 1:1 with the server.
 * Both sides are absolute Linux paths — the server and its download
 * clients run containers on one host. The length cap is Linux's PATH_MAX.
 */
export const REMOTE_PATH_MAPPING = z.object({
  clientPath: z.string().max(4096),
  serverPath: z.string().max(4096),
});
export type RemotePathMapping = z.infer<typeof REMOTE_PATH_MAPPING>;

/**
 * A download-client configuration. Never carries the password — only the
 * fact that one is configured; the username is not secret and is exposed
 * so the settings UI (#33) can show it.
 */
export const DOWNLOAD_CLIENT_DTO = z.object({
  id: z.string(),
  name: z.string(),
  type: DOWNLOAD_CLIENT_TYPE,
  url: z.string(),
  /** Login username (Transmission basic-auth, qBittorrent Web-API login);
   *  null when no auth is configured. */
  username: z.string().nullable(),
  createdAt: z.string(),
  /** Last health-check outcome, or null when never checked. */
  health: DOWNLOAD_CLIENT_HEALTH.nullable(),
  /**
   * Seed limits stored for this client (#33): null = no limit. Enforcement
   * ships with the grab slices that add torrents — both implemented
   * clients apply them per torrent (Transmission through a torrent-set
   * follow-up, qBittorrent through add-endpoint fields).
   */
  seedRatioLimit: z.number().nullable(),
  /**
   * Maximum idle-seeding time in minutes (#33); null = no limit.
   * qBittorrent before 4.6 has no idle limit and applies it to the total
   * seeding time.
   */
  seedLimitMinutes: z.number().nullable(),
  /**
   * Remote path mappings (#336): ordered client-path → server-path
   * prefix pairs applied when the import pipeline resolves a torrent's
   * save path; empty = paths assumed 1:1.
   */
  remotePathMappings: z.array(REMOTE_PATH_MAPPING),
});
export type DownloadClientDto = z.infer<typeof DOWNLOAD_CLIENT_DTO>;

/**
 * Add/edit request. `username` + `password` are the client's login
 * credentials (Transmission RPC basic-auth, qBittorrent Web-API login):
 * both or neither — supplying exactly one is rejected. On edit, omitting
 * both keeps the stored credential; there is no credential-clearing path
 * (same posture as media servers).
 */
export const DOWNLOAD_CLIENT_REQUEST = z.object({
  name: z.string().trim().min(1).max(100),
  type: DOWNLOAD_CLIENT_TYPE,
  url: z.url(),
  username: z.string().trim().min(1).max(100).optional(),
  password: z.string().min(1).max(1024).optional(),
  // Seed limits (#33). On update: omitted keeps the stored value, null
  // clears it. Both are optional everywhere — a client without limits is
  // the common case.
  seedRatioLimit: z.number().finite().positive().nullable().optional(),
  seedLimitMinutes: z.number().int().positive().nullable().optional(),
  // Remote path mappings (#336). On update: omitted keeps the stored
  // list, an empty array clears it. The count cap keeps a malformed
  // request from stuffing the settings row; the service enforces the
  // path semantics (absolute, normalized, unambiguous prefixes).
  remotePathMappings: z.array(REMOTE_PATH_MAPPING).max(100).optional(),
});
export type DownloadClientRequest = z.infer<typeof DOWNLOAD_CLIENT_REQUEST>;

/**
 * Acquisition defaults (#33): which download client each module grabs
 * through by default, and the category grabs tag torrents with. Stored in
 * the settings table under download.default-client.<module> /
 * download.category.<module>. The GET view is the EFFECTIVE settings: an
 * unset category reads as its module id (the default — it classifies back
 * to the module in the import pipeline's map, #32), and an unset default
 * client reads as null ("pick one at grab time").
 */
export const DOWNLOAD_ACQUISITION_DEFAULTS = z.object({
  defaultClients: z.object({
    tv: z.string().nullable(),
    movies: z.string().nullable(),
    music: z.string().nullable(),
    books: z.string().nullable(),
  }),
  categories: z.object({
    tv: z.string(),
    movies: z.string(),
    music: z.string(),
    books: z.string(),
  }),
});
export type DownloadAcquisitionDefaults = z.infer<typeof DOWNLOAD_ACQUISITION_DEFAULTS>;

/**
 * Partial update: an omitted module keeps its stored value. A null default
 * client clears it; a null category restores the module-id default. A
 * default client must name an existing client, and a category must classify
 * to its OWN module (#32's map) — so every grab stays importable.
 */
export const DOWNLOAD_ACQUISITION_DEFAULTS_REQUEST = z.object({
  defaultClients: z
    .object({
      tv: z.string().nullable().optional(),
      movies: z.string().nullable().optional(),
      music: z.string().nullable().optional(),
      books: z.string().nullable().optional(),
    })
    .optional(),
  categories: z
    .object({
      tv: z.string().nullable().optional(),
      movies: z.string().nullable().optional(),
      music: z.string().nullable().optional(),
      books: z.string().nullable().optional(),
    })
    .optional(),
});
export type DownloadAcquisitionDefaultsRequest = z.infer<
  typeof DOWNLOAD_ACQUISITION_DEFAULTS_REQUEST
>;

/**
 * Normalized torrent state across download clients — Transmission reports
 * numeric statuses, qBittorrent string ones (#31); both map onto this set.
 */
export const TORRENT_STATUS = z.enum([
  'paused',
  'queued',
  'verifying',
  'downloading',
  'seeding',
  'error',
]);
export type TorrentStatus = z.infer<typeof TORRENT_STATUS>;

/**
 * A torrent as reported by a download client (issue #30). Reads are live
 * from the client — Mediarr keeps no local torrent rows until the import
 * pipeline (#32) needs to track grabs.
 */
export const TORRENT_DTO = z.object({
  /** Client-stable torrent identifier: the info hash. */
  id: z.string(),
  /**
   * The v1 info hash, present only when `id` is a different one:
   * qBittorrent lists a hybrid torrent by its truncated v2 hash, while the
   * magnet that added it names the v1 hash.
   */
  infoHashV1: z.string().optional(),
  name: z.string(),
  status: TORRENT_STATUS,
  /** Fraction complete, 0..1. */
  progress: z.number().min(0).max(1),
  /** Where the client writes the data; null when the client doesn't report it. */
  downloadPath: z.string().nullable(),
  /** The client's category/label; null when the torrent carries none. */
  category: z.string().nullable(),
  addedAt: z.string().nullable(),
  /** When the download completed; null until it has. */
  completedAt: z.string().nullable(),
});
export type TorrentDto = z.infer<typeof TORRENT_DTO>;

/**
 * Add-torrent request (issue #30). `link` is a magnet URI or an http(s) URL
 * of a .torrent file — the client fetches URLs itself. `category` maps to
 * the client's category/label concept, `path` to the download directory, and
 * `paused` adds the torrent stopped — the "delayed start" knob; release
 * aging at grab time belongs to the grab pipelines (#29 and friends).
 */
export const TORRENT_ADD_REQUEST = z.object({
  link: z.string().trim().min(1).max(8192),
  category: z.string().trim().min(1).max(100).optional(),
  path: z.string().trim().min(1).max(1024).optional(),
  paused: z.boolean().optional(),
  // Seed limits (#33 store-now/apply-at-grab, enforced by the grab slices):
  // the grab service fills these from the client's stored limits. A client
  // applies them per-torrent where its RPC supports it — see the client
  // implementations for what Transmission and qBittorrent actually accept.
  seedRatioLimit: z.number().finite().positive().optional(),
  seedLimitMinutes: z.number().int().positive().optional(),
});
export type TorrentAddRequest = z.infer<typeof TORRENT_ADD_REQUEST>;

/**
 * Outcome of adding a torrent. Transmission reports the added torrent's
 * identity immediately; qBittorrent's add endpoint returns no body, so
 * `id` is parsed from a magnet's info hash when present and `name` stays
 * null until the client fetches metadata. `duplicate` is best-effort —
 * qBittorrent 5.2+ reports it through a 409; pre-5.2 confirms a magnet
 * add by listing its torrents, and a refused URL add surfaces as an
 * error (#284).
 */
export const TORRENT_ADD_RESULT = z.object({
  id: z.string().nullable(),
  name: z.string().nullable(),
  duplicate: z.boolean(),
});
export type TorrentAddResult = z.infer<typeof TORRENT_ADD_RESULT>;

/**
 * Import placement mode (#32). `hardlink` keeps the download in the client
 * so seeding continues — the default posture; `move` transfers ownership.
 * Across filesystems both modes copy: files always arrive, and only `move`
 * removes the download-side copy.
 */
export const DOWNLOAD_IMPORT_MODE = z.enum(['hardlink', 'move']);
export type DownloadImportMode = z.infer<typeof DOWNLOAD_IMPORT_MODE>;

/** One processed torrent's outcome — success or a static failure reason. */
export const DOWNLOAD_IMPORT_STATUS = z.enum(['imported', 'failed']);
export type DownloadImportStatus = z.infer<typeof DOWNLOAD_IMPORT_STATUS>;

/**
 * Static failure reasons (#32) — the same never-derive-from-upstream-text
 * posture as every other reason code surface. Failed imports are reported,
 * never silently dropped: fixable ones retry on their own (#281), and any
 * failed row can be retried by hand through its retry route.
 */
export const DOWNLOAD_IMPORT_REASON = z.enum([
  'no_category',
  'unknown_category',
  'no_save_path',
  'no_files',
  'no_root_folder',
  'unparseable',
  'target_conflict',
  'io_error',
  // Grab-expiry verdicts (#281): the torrent left the download client
  // before it could be imported, or never completed within the stale
  // window. Release faults — the item is still wanted, so the wanted
  // sweeps look for another release.
  'torrent_gone',
  'stale',
  // Grab-time verdict (#284): the download client refused the release, so
  // there was never a torrent to import. A release fault as well.
  'add_rejected',
]);
export type DownloadImportReason = z.infer<typeof DOWNLOAD_IMPORT_REASON>;

/**
 * Import settings (#32): the placement mode and the optional file mode
 * (octal, applied via chmod after placement; null leaves permissions
 * untouched). Ownership/chown is deliberately absent — it needs root and
 * uid configuration and follows as its own issue.
 */
export const DOWNLOAD_IMPORT_SETTINGS = z.object({
  mode: DOWNLOAD_IMPORT_MODE,
  fileMode: z.string().nullable(),
});
export type DownloadImportSettings = z.infer<typeof DOWNLOAD_IMPORT_SETTINGS>;

/** 3–4 octal digits, leading zero optional ("644", "0644", "0755"). */
export const DOWNLOAD_IMPORT_FILE_MODE_PATTERN = /^0?[0-7]{3,4}$/;

/** Settings edit request; omitted fields keep their stored value. */
export const DOWNLOAD_IMPORT_SETTINGS_REQUEST = z.object({
  mode: DOWNLOAD_IMPORT_MODE.optional(),
  fileMode: z.string().regex(DOWNLOAD_IMPORT_FILE_MODE_PATTERN).nullable().optional(),
});
export type DownloadImportSettingsRequest = z.infer<typeof DOWNLOAD_IMPORT_SETTINGS_REQUEST>;

/**
 * One tracked download import (#32): the outcome of processing one
 * completed torrent. `moduleId` is null when the torrent carried no
 * category or one that maps to no module — the row still exists so the
 * failure is reported, never dropped.
 */
export const DOWNLOAD_IMPORT_DTO = z.object({
  id: z.string(),
  clientId: z.string(),
  torrentId: z.string(),
  /** The torrent's name at import time. */
  name: z.string(),
  moduleId: ROOT_FOLDER_MODULE.nullable(),
  status: DOWNLOAD_IMPORT_STATUS,
  reason: DOWNLOAD_IMPORT_REASON.nullable(),
  filesImported: z.number().int().min(0),
  /** Media files skipped: unparseable, or already present with equal size. */
  filesSkipped: z.number().int().min(0),
  createdAt: z.string(),
});
export type DownloadImportDto = z.infer<typeof DOWNLOAD_IMPORT_DTO>;

export const DOWNLOAD_IMPORT_LIST_RESPONSE = z.object({
  imports: z.array(DOWNLOAD_IMPORT_DTO),
});
export type DownloadImportListResponse = z.infer<typeof DOWNLOAD_IMPORT_LIST_RESPONSE>;

/**
 * Grab records (#29): a release pushed to a download client. The status
 * lifecycle is the import pipeline's verdict stamped onto the grab —
 * `sent` until the sweep processes the torrent, then `imported` or
 * `failed` with the same static reason vocabulary as download imports.
 * Module-neutral vocabulary (#145): every module's grab rows share it,
 * and #161/#176 reuse it unchanged.
 */
export const GRAB_STATUS = z.enum(['sent', 'imported', 'failed']);
export type GrabStatus = z.infer<typeof GRAB_STATUS>;

/**
 * The release-snapshot base every module's grab request carries
 * (#29/#145/#161): indexer search results are not persisted, so the grab
 * carries what the search produced. `clientId` overrides the module's
 * default client; `rootFolderId` overrides where the import sweep places
 * the files (#32 deferred root-folder-at-grab-time to the grab pipelines);
 * both are optional. Each module extends the base with its own scope id —
 * the wire DTOs stay module-explicit (`seriesId`/`movieId`/`albumId`/`bookId`).
 */
export const GRAB_REQUEST_BASE = z.object({
  title: z.string().trim().min(1).max(500),
  downloadUrl: z.string().trim().min(1).max(8192),
  guid: z.string().trim().min(1).max(500).nullable().optional(),
  size: z.number().int().nonnegative().nullable().optional(),
  seeders: z.number().int().nonnegative().nullable().optional(),
  /** The release's Torznab/Newznab category id, when the feed carried one. */
  category: z.number().int().nonnegative().nullable().optional(),
  rootFolderId: z.string().uuid().nullable().optional(),
  clientId: z.string().uuid().optional(),
});

/** Grab request (#29): the release snapshot plus the series it targets. */
export const TV_GRAB_REQUEST = GRAB_REQUEST_BASE.extend({
  seriesId: z.string().uuid(),
});
export type TvGrabRequest = z.infer<typeof TV_GRAB_REQUEST>;

/** Grab request (#145): the release snapshot plus the movie it targets. */
export const MOVIE_GRAB_REQUEST = GRAB_REQUEST_BASE.extend({
  movieId: z.string().uuid(),
});
export type MovieGrabRequest = z.infer<typeof MOVIE_GRAB_REQUEST>;

/** Grab request (#161): the release snapshot plus the album it targets. */
export const MUSIC_GRAB_REQUEST = GRAB_REQUEST_BASE.extend({
  albumId: z.string().uuid(),
});
export type MusicGrabRequest = z.infer<typeof MUSIC_GRAB_REQUEST>;

/** Grab request (#176): the release snapshot plus the book it targets. */
export const BOOK_GRAB_REQUEST = GRAB_REQUEST_BASE.extend({
  bookId: z.string().uuid(),
});
export type BookGrabRequest = z.infer<typeof BOOK_GRAB_REQUEST>;

/**
 * The grab-DTO fields every module's history surface shares (#29/#145/#161).
 * `clientName` is joined server-side so the history surface never needs
 * the client list; `torrentId` is null until the client reports the
 * torrent's identity (qBittorrent .torrent adds return no id up front).
 */
const GRAB_DTO_BASE = z.object({
  id: z.string(),
  title: z.string(),
  downloadUrl: z.string(),
  guid: z.string().nullable(),
  size: z.number().nullable(),
  seeders: z.number().nullable(),
  category: z.number().nullable(),
  clientId: z.string(),
  clientName: z.string(),
  torrentId: z.string().nullable(),
  status: GRAB_STATUS,
  reason: DOWNLOAD_IMPORT_REASON.nullable(),
  rootFolderId: z.string().nullable(),
  createdAt: z.string(),
});

/** One TV grab (#29); the scope id names the series. */
export const TV_GRAB_DTO = GRAB_DTO_BASE.extend({
  seriesId: z.string(),
});
export type TvGrabDto = z.infer<typeof TV_GRAB_DTO>;

/** One movie grab (#145); the scope id names the movie. */
export const MOVIE_GRAB_DTO = GRAB_DTO_BASE.extend({
  movieId: z.string(),
});
export type MovieGrabDto = z.infer<typeof MOVIE_GRAB_DTO>;

/** One music grab (#161); the scope id names the album. */
export const MUSIC_GRAB_DTO = GRAB_DTO_BASE.extend({
  albumId: z.string(),
});
export type MusicGrabDto = z.infer<typeof MUSIC_GRAB_DTO>;

/** One book grab (#176); the scope id names the book. */
export const BOOK_GRAB_DTO = GRAB_DTO_BASE.extend({
  bookId: z.string(),
});
export type BookGrabDto = z.infer<typeof BOOK_GRAB_DTO>;

export const TV_GRAB_LIST_RESPONSE = z.object({
  grabs: z.array(TV_GRAB_DTO),
});
export type TvGrabListResponse = z.infer<typeof TV_GRAB_LIST_RESPONSE>;

export const MOVIE_GRAB_LIST_RESPONSE = z.object({
  grabs: z.array(MOVIE_GRAB_DTO),
});
export type MovieGrabListResponse = z.infer<typeof MOVIE_GRAB_LIST_RESPONSE>;

export const MUSIC_GRAB_LIST_RESPONSE = z.object({
  grabs: z.array(MUSIC_GRAB_DTO),
});
export type MusicGrabListResponse = z.infer<typeof MUSIC_GRAB_LIST_RESPONSE>;

export const BOOK_GRAB_LIST_RESPONSE = z.object({
  grabs: z.array(BOOK_GRAB_DTO),
});
export type BookGrabListResponse = z.infer<typeof BOOK_GRAB_LIST_RESPONSE>;

/**
 * Search fan-out outcome: merged, deduplicated releases plus per-indexer
 * failures. A search where some indexers failed still answers 200 — the
 * errors array says which indexers didn't contribute.
 */
export const INDEXER_SEARCH_RESPONSE = z.object({
  results: z.array(INDEXER_RELEASE),
  errors: z.array(INDEXER_SEARCH_ERROR),
});
export type IndexerSearchResponse = z.infer<typeof INDEXER_SEARCH_RESPONSE>;

/**
 * Library text-search hit (M16 slice C, issue #217): one tracked entity
 * matching a query. `type` says which entity the id addresses — a music
 * artist and a music album are different types — and `context` carries the
 * parent's name for child entities (an album's artist, a book's author),
 * null for top-level entities. The id is the library row's primary key:
 * the same key the get_item MCP tool resolves.
 */
export const LIBRARY_SEARCH_HIT = z.object({
  module: z.enum(['tv', 'movies', 'music', 'books']),
  type: z.enum(['series', 'movie', 'artist', 'album', 'author', 'book']),
  id: z.string(),
  /** The entity's title — or name, for artists and authors. */
  title: z.string(),
  /** Parent name for child entities; null for top-level entities. */
  context: z.string().nullable(),
  /** Release year for movies, albums and books; null otherwise or unknown. */
  year: z.number().nullable(),
  monitored: z.boolean(),
});
export type LibrarySearchHit = z.infer<typeof LIBRARY_SEARCH_HIT>;

/**
 * Library search outcome: hits grouped by module and entity type, each
 * group ordered exact title match first, then prefix matches, then the
 * rest by title. `truncated` is true when any group had more matches than
 * the limit. The MCP search_library tool's output shape.
 */
export const LIBRARY_SEARCH_RESPONSE = z.object({
  results: z.array(LIBRARY_SEARCH_HIT),
  truncated: z.boolean(),
});
export type LibrarySearchResponse = z.infer<typeof LIBRARY_SEARCH_RESPONSE>;

/**
 * The size facts every capped MCP list carries (issue #217): how many items
 * exist in total, and whether this answer leaves any of them out.
 */
const MCP_PAGE_FIELDS = {
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
};

/** The MCP get_calendar output: one page of the REST calendar response. */
export const MCP_CALENDAR_RESPONSE = TV_CALENDAR_RESPONSE_DTO.extend(MCP_PAGE_FIELDS);
export type McpCalendarResponse = z.infer<typeof MCP_CALENDAR_RESPONSE>;

/** The MCP get_missing output: one page of the REST missing response. */
export const MCP_MISSING_RESPONSE = TV_MISSING_RESPONSE_DTO.extend(MCP_PAGE_FIELDS);
export type McpMissingResponse = z.infer<typeof MCP_MISSING_RESPONSE>;

/**
 * A release as the MCP search_releases tool shows it. Private indexers and
 * proxies sign download links — and guids, which are often links too — with
 * the account's API key or passkey, and tool output ends up with a model
 * provider, so neither field leaves the server here.
 */
export const MCP_RELEASE = INDEXER_RELEASE.omit({ downloadUrl: true, guid: true });
export type McpRelease = z.infer<typeof MCP_RELEASE>;

export const MCP_RELEASE_SEARCH_RESPONSE = INDEXER_SEARCH_RESPONSE.extend({
  results: z.array(MCP_RELEASE),
  ...MCP_PAGE_FIELDS,
});
export type McpReleaseSearchResponse = z.infer<typeof MCP_RELEASE_SEARCH_RESPONSE>;

/**
 * A tracked music artist (M6, issue #40). Artists anchor the Lidarr-parity
 * album/track hierarchy; artistMbid is the MusicBrainz provider key (#39),
 * null until the artist is matched.
 */
export const MUSIC_ARTIST_DTO = z.object({
  id: z.string(),
  artistMbid: z.string().nullable(),
  name: z.string(),
  sortName: z.string().nullable(),
  monitored: z.boolean(),
  /** Artist folder on disk; null until a root folder assigns one. */
  path: z.string().nullable(),
  /** Quality profile (issue #41); null → the default profile. */
  qualityProfileId: z.string().nullable(),
  /**
   * Proxied artwork URL (mediaItemArtworkPath, issue #172) — present only
   * when the artist is linked to a synced media-server item that carries an
   * image. Null rows render the initial tile.
   */
  artworkUrl: z.string().nullable(),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
});
export type MusicArtistDto = z.infer<typeof MUSIC_ARTIST_DTO>;

/** A tracked music album (M6, issue #40); hangs off an artist. */
export const MUSIC_ALBUM_DTO = z.object({
  id: z.string(),
  artistId: z.string(),
  title: z.string(),
  releaseMbid: z.string().nullable(),
  /** MusicBrainz release-group MBID; groups alternate editions of one album. */
  releaseGroupId: z.string().nullable(),
  year: z.number().nullable(),
  monitored: z.boolean(),
  /** Synced media-server item this album is matched to (issue #160), if any. */
  mediaItemId: z.string().nullable(),
  /**
   * Proxied artwork URL (mediaItemArtworkPath, issue #172) — present only
   * when the album's linked media-server item carries an image. Null rows
   * render the initial tile.
   */
  artworkUrl: z.string().nullable(),
  /**
   * Quality slot (MUSIC_FILE_QUALITY, issue #41). Albums carry no grade
   * of their own in v1 — tracks are the files — so this stays null and
   * is typed for the slot's contract, never-guessed like every producer.
   */
  quality: MUSIC_FILE_QUALITY.nullable(),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
});
export type MusicAlbumDto = z.infer<typeof MUSIC_ALBUM_DTO>;

/** A tracked music track (M6, issue #40); hangs off an album. */
export const MUSIC_TRACK_DTO = z.object({
  id: z.string(),
  albumId: z.string(),
  discNumber: z.number(),
  /** Null when tag parsing can't establish a track position. */
  trackNumber: z.number().nullable(),
  title: z.string().nullable(),
  durationMs: z.number().nullable(),
  /** ISRC identifying the recording; nullable, never guessed. */
  isrc: z.string().nullable(),
  /** Synced media-server item this track is matched to (issue #160), if any. */
  mediaItemId: z.string().nullable(),
  filePath: z.string().nullable(),
  /**
   * Graded file quality (MUSIC_FILE_QUALITY, issue #41); null until the
   * file is imported or re-graded. Typed since #41: every producer parses
   * it never-guessed before serializing.
   */
  quality: MUSIC_FILE_QUALITY.nullable(),
});
export type MusicTrackDto = z.infer<typeof MUSIC_TRACK_DTO>;

/**
 * Library views (issue #42): the artist grid the Music page consumes and
 * the artist/album detail reads behind it. Artwork rides along on the
 * artist/album DTOs (issue #172): the server computes `artworkUrl` from
 * the row's linked media-server item, so the grid renders art without any
 * client-side derivation.
 */
export const MUSIC_LIBRARY_LIST_RESPONSE_DTO = z.object({
  artists: z.array(MUSIC_ARTIST_DTO),
});
export type MusicLibraryListResponse = z.infer<typeof MUSIC_LIBRARY_LIST_RESPONSE_DTO>;

export const MUSIC_LIBRARY_DETAIL_DTO = z.object({
  artist: MUSIC_ARTIST_DTO,
  albums: z.array(MUSIC_ALBUM_DTO),
});
export type MusicLibraryDetailDto = z.infer<typeof MUSIC_LIBRARY_DETAIL_DTO>;

export const MUSIC_ALBUM_DETAIL_DTO = z.object({
  album: MUSIC_ALBUM_DTO,
  tracks: z.array(MUSIC_TRACK_DTO),
});
export type MusicAlbumDetailDto = z.infer<typeof MUSIC_ALBUM_DETAIL_DTO>;

/**
 * A wanted-list row with its hierarchy context (issue #42): track fields
 * plus the artist/album names. Track titles are nullable and meaningless
 * without context, so the UI renders rows from these fields — the JSON is
 * a superset of MUSIC_TRACK_DTO, the #41 fields unchanged.
 */
export const MUSIC_WANTED_TRACK_DTO = MUSIC_TRACK_DTO.extend({
  artistName: z.string(),
  albumTitle: z.string(),
});
export type MusicWantedTrackDto = z.infer<typeof MUSIC_WANTED_TRACK_DTO>;

/**
 * Wanted list (issue #41): tracks whose stored grade ranks below their
 * artist's EFFECTIVE profile cutoff (assigned profile, else the seeded
 * default) and upgrades are allowed. Candidates come from the stored
 * filename grade, never guessed — ungraded tracks are absent. The
 * movie-shaped `missing` half (monitored albums with no file) has no
 * music counterpart in this slice.
 */
export const MUSIC_WANTED_RESPONSE_DTO = z.object({
  upgradeCandidates: z.array(MUSIC_WANTED_TRACK_DTO),
});
export type MusicWantedResponse = z.infer<typeof MUSIC_WANTED_RESPONSE_DTO>;

/**
 * A MusicBrainz artist search hit (M6, issue #39). MusicBrainz search
 * answers with a relevance score and a disambiguation comment — the UI
 * needs both to tell same-name artists apart.
 */
export const MUSIC_METADATA_SEARCH_HIT = z.object({
  artistMbid: z.string(),
  name: z.string(),
  /** MB disambiguation comment; null when the artist has none. */
  disambiguation: z.string().nullable(),
  /** MB relevance score (0–100); null when the endpoint omits it. */
  score: z.number().int().nullable(),
});
export type MusicMetadataSearchHit = z.infer<typeof MUSIC_METADATA_SEARCH_HIT>;

/** A release-group reference under an artist (M6, issue #39). */
export const MUSIC_METADATA_RELEASE_REF = z.object({
  releaseGroupId: z.string(),
  title: z.string(),
  disambiguation: z.string().nullable(),
});
export type MusicMetadataReleaseRef = z.infer<typeof MUSIC_METADATA_RELEASE_REF>;

/**
 * Full artist details from MusicBrainz (M6, issue #39). MusicBrainz stores
 * life-span dates as free-form strings ("1992", "1992-06"); beginDate is
 * passed through as stored, never normalized or guessed.
 */
export const MUSIC_METADATA = z.object({
  artistMbid: z.string(),
  name: z.string(),
  sortName: z.string().nullable(),
  disambiguation: z.string().nullable(),
  /** MB artist type ("Person", "Group", …); free text, null when absent. */
  type: z.string().nullable(),
  country: z.string().nullable(),
  /** Life-span begin date as MusicBrainz stores it; null when unknown. */
  beginDate: z.string().nullable(),
  /** Release groups credited to the artist. */
  releases: z.array(MUSIC_METADATA_RELEASE_REF),
});
export type MusicMetadata = z.infer<typeof MUSIC_METADATA>;

/** One edition (release) under a release group (M6, issue #39). */
export const MUSIC_ALBUM_RELEASE_REF = z.object({
  releaseMbid: z.string(),
  title: z.string(),
  /** Edition marker ("mono, 1st press", …); null when MB has none. */
  disambiguation: z.string().nullable(),
  /** Release date as MusicBrainz stores it ("1992", "1992-06-03"); null when unknown. */
  date: z.string().nullable(),
  country: z.string().nullable(),
});
export type MusicAlbumReleaseRef = z.infer<typeof MUSIC_ALBUM_RELEASE_REF>;

/**
 * Album (release-group) detail with Cover Art Archive artwork (M6, issue
 * #39). coverArtUrl is the CASA front cover (500px preferred); null when
 * CASA has no art for the group — cover art is best-effort, never guessed.
 */
export const MUSIC_ALBUM_METADATA = z.object({
  releaseGroupId: z.string(),
  title: z.string(),
  disambiguation: z.string().nullable(),
  /** Year of the group's primary release event; null when MB reports none. */
  firstReleaseYear: z.number().int().nullable(),
  coverArtUrl: z.string().nullable(),
  /** Editions (releases) of this group, in MB order. */
  releases: z.array(MUSIC_ALBUM_RELEASE_REF),
});
export type MusicAlbumMetadata = z.infer<typeof MUSIC_ALBUM_METADATA>;

/**
 * A track on a release (M6, issue #39) — the recording-level data #160's
 * import uses for MusicBrainz-first attribution.
 */
export const MUSIC_RELEASE_TRACK = z.object({
  /** MusicBrainz recording MBID; null when MB omits it. */
  recordingMbid: z.string().nullable(),
  /** Empty string when MB provides no title — never invented. */
  title: z.string(),
  /** Track position within its medium; null when unknown. */
  position: z.number().int().nullable(),
  /** Track length in milliseconds; null when MB reports none. */
  durationMs: z.number().int().nullable(),
  /** Credited artist names joined in MB order; null when absent. */
  artistCredit: z.string().nullable(),
});
export type MusicReleaseTrack = z.infer<typeof MUSIC_RELEASE_TRACK>;

/** A medium (disc) of a release with its tracks (M6, issue #39). */
export const MUSIC_RELEASE_MEDIA = z.object({
  /** Medium position (disc number); null when unknown. */
  position: z.number().int().nullable(),
  tracks: z.array(MUSIC_RELEASE_TRACK),
});
export type MusicReleaseMedia = z.infer<typeof MUSIC_RELEASE_MEDIA>;

/** Full release detail with its track list (M6, issue #39). */
export const MUSIC_RELEASE_METADATA = z.object({
  releaseMbid: z.string(),
  title: z.string(),
  /** Release date as MusicBrainz stores it; null when unknown. */
  date: z.string().nullable(),
  country: z.string().nullable(),
  /** Media (discs) with tracks, in MB order. */
  media: z.array(MUSIC_RELEASE_MEDIA),
});
export type MusicReleaseMetadata = z.infer<typeof MUSIC_RELEASE_METADATA>;

/**
 * Book quality model (M7, issue #45) — format-based grading with NO
 * resolution concept, the books half of the quality vocabulary. Same
 * contract as the video catalog (#109) and music (#41): static,
 * code-managed (no DB rows, no definition CRUD), array order is the
 * preference order best first, and grading compares against it.
 *
 * Unlike audio, book formats have no objective quality hierarchy — the
 * ranking is a documented product decision (user-approved 2026-12-16):
 * portability first. EPUB (the open reflowable standard) ranks above
 * PDF (universal fixed-layout), which ranks above the Kindle formats —
 * AZW3 (the modern one) above MOBI (the legacy one; Amazon ended MOBI
 * support for Send-to-Kindle). Audiobook formats (m4b, …) belong to
 * M11's vocabulary and grade null here — never guessed (mirrors the
 * music-audiobooks deferral).
 */
export const BOOK_QUALITY_FORMATS = ['epub', 'pdf', 'azw3', 'mobi'] as const;

export const BOOK_QUALITY = z.object({
  format: z.enum(BOOK_QUALITY_FORMATS),
});
export type BookQuality = z.infer<typeof BOOK_QUALITY>;

/** Every catalog format, best first — the seeded "Any" profile's list. */
export function allBookQualities(): BookQuality[] {
  return BOOK_QUALITY_FORMATS.map((format) => ({ format }));
}

/** The graded file quality stored in book_editions.quality (contract from #45). */
export const BOOK_FILE_QUALITY = BOOK_QUALITY.extend({
  /** How the quality was determined; filename extension for now (#45). */
  gradedFrom: z.literal('filename'),
});
export type BookFileQuality = z.infer<typeof BOOK_FILE_QUALITY>;

/**
 * Book quality profile (M7, issue #45) — the books counterpart of the
 * music profile (#41) on a parallel table: a format allow-list instead
 * of resolution/source, same preference-order and cutoff semantics.
 */
export const BOOK_QUALITY_PROFILE_REQUEST = z.object({
  name: z.string().trim().min(1).max(100),
  /** Non-empty allow-list; duplicate formats are rejected. */
  qualities: z.array(BOOK_QUALITY).min(1),
  upgradeAllowed: z.boolean(),
});
export type BookQualityProfileRequest = z.infer<typeof BOOK_QUALITY_PROFILE_REQUEST>;

export const BOOK_QUALITY_PROFILE_DTO = z.object({
  id: z.string(),
  name: z.string(),
  /** The seeded default ("Any"); protected from deletion. */
  isDefault: z.boolean(),
  qualities: z.array(BOOK_QUALITY),
  upgradeAllowed: z.boolean(),
  createdAt: z.string(),
});
export type BookQualityProfileDto = z.infer<typeof BOOK_QUALITY_PROFILE_DTO>;

/**
 * Author→profile assignment; null resets the author to the default
 * profile. Readarr assigns quality profiles per author (an author's whole
 * library shares one profile), so the books assignment lives on the
 * author — like music (#41), unlike movies (#37) where it lives on the
 * movie.
 */
export const BOOK_PROFILE_REQUEST = z.object({
  profileId: z.uuid().nullable(),
});
export type BookProfileRequest = z.infer<typeof BOOK_PROFILE_REQUEST>;

/**
 * Admin monitored-toggle request for authors and books (issue #46) — the
 * books counterpart of MUSIC_MONITORED_REQUEST, one shape serving both
 * entities (Readarr monitors at both levels).
 */
export const BOOK_MONITORED_REQUEST = z.object({
  monitored: z.boolean(),
});
export type BookMonitoredRequest = z.infer<typeof BOOK_MONITORED_REQUEST>;

/**
 * Book naming (M7, issue #45). One global format template renders the
 * target edition filename; the vocabulary mirrors the episode/movie/
 * music ones with book data. Config + preview only: actual file renaming
 * is M10 — and so is the per-book directory level a real layout needs
 * (the preview shows the author folder, like the other modules show the
 * entity folder).
 */
export const BOOK_NAMING_PLACEHOLDERS = ['{author}', '{title}', '{year}'] as const;

/** Readarr-like default; reads fall back to it until the first PUT stores one. */
export const BOOK_NAMING_DEFAULT_FORMAT = '{author} - {title}';

export const BOOK_NAMING_FORMAT_MAX_LENGTH = 200;

export type BookNamingFormatParse = NamingFormatParse;

export function parseBookNamingFormat(value: unknown): BookNamingFormatParse {
  return parseNamingFormat(value, BOOK_NAMING_PLACEHOLDERS, BOOK_NAMING_FORMAT_MAX_LENGTH);
}

export const BOOK_NAMING_REQUEST = z.object({
  format: z.string().trim().min(1),
});
export type BookNamingRequest = z.infer<typeof BOOK_NAMING_REQUEST>;

export const BOOK_NAMING_DTO = z.object({
  format: z.string(),
});
export type BookNamingDto = z.infer<typeof BOOK_NAMING_DTO>;

export const BOOK_NAMING_PREVIEW_REQUEST = z.object({
  editionId: z.uuid(),
  /**
   * Optional format override so the settings UI can preview an
   * in-progress edit live (mirrors issues #112/#37/#41); the service
   * validates it exactly like a stored format. Omitted → the stored
   * format renders.
   */
  format: z.string().optional(),
});
export type BookNamingPreviewRequest = z.infer<typeof BOOK_NAMING_PREVIEW_REQUEST>;

/**
 * Preview render of a tracked edition. `path` is the author folder prefix
 * when the author has one assigned, null otherwise — an unassigned author
 * previews as the bare filename with no directory.
 */
export const BOOK_NAMING_PREVIEW_DTO = z.object({
  editionId: z.string(),
  fileName: z.string(),
  path: z.string().nullable(),
});
export type BookNamingPreviewDto = z.infer<typeof BOOK_NAMING_PREVIEW_DTO>;

/**
 * A tracked book author (M7, issue #44). Authors anchor the Readarr-parity
 * book/edition hierarchy; authorKey is the OpenLibrary provider key (#43),
 * null until the author is matched.
 */
export const BOOK_AUTHOR_DTO = z.object({
  id: z.string(),
  /** OpenLibrary author key (bare OLID); null until matched. */
  authorKey: z.string().nullable(),
  name: z.string(),
  sortName: z.string().nullable(),
  monitored: z.boolean(),
  /** Author folder on disk; null until a root folder assigns one. */
  path: z.string().nullable(),
  /** Quality profile (issue #45); null → the default profile. */
  qualityProfileId: z.string().nullable(),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
});
export type BookAuthorDto = z.infer<typeof BOOK_AUTHOR_DTO>;

/** A tracked book (M7, issue #44); hangs off an author. */
export const BOOK_DTO = z.object({
  id: z.string(),
  authorId: z.string(),
  title: z.string(),
  /** OpenLibrary work key; groups the editions of one book. */
  workKey: z.string().nullable(),
  year: z.number().nullable(),
  monitored: z.boolean(),
  /** Full ISO-8601 timestamp. */
  createdAt: z.string(),
});
export type BookDto = z.infer<typeof BOOK_DTO>;

/** A tracked book edition/file (M7, issue #44); hangs off a book. */
export const BOOK_EDITION_DTO = z.object({
  id: z.string(),
  bookId: z.string(),
  /** OpenLibrary edition key; null until matched. */
  editionKey: z.string().nullable(),
  isbn10: z.string().nullable(),
  isbn13: z.string().nullable(),
  /**
   * Extension-derived format token (#175). Free text by design: it records
   * what the file IS — including formats outside the graded vocabulary
   * (#45: 'azw', 'fb2', …) — while `quality` grades only catalog formats,
   * never-guessed.
   */
  format: z.string().nullable(),
  /** Synced media-server item this file is matched to (issue #175), if any. */
  mediaItemId: z.string().nullable(),
  filePath: z.string().nullable(),
  /**
   * Graded file quality (BOOK_FILE_QUALITY); null until a file is imported
   * or re-graded (#45/#175). Typed since #45: the slot's shape is the #45
   * contract, and every producer parses it never-guessed before serializing.
   */
  quality: BOOK_FILE_QUALITY.nullable(),
});
export type BookEditionDto = z.infer<typeof BOOK_EDITION_DTO>;

/**
 * Library views (issue #46): the author grid the Books page consumes and
 * the author/book detail reads behind it. authorKey doubles as the
 * OpenLibrary photo key — the grid derives each matched author's photo
 * URL from it (#192) — while the detail reads render no artwork.
 */
export const BOOK_LIBRARY_LIST_RESPONSE_DTO = z.object({
  authors: z.array(BOOK_AUTHOR_DTO),
});
export type BookLibraryListResponse = z.infer<typeof BOOK_LIBRARY_LIST_RESPONSE_DTO>;

export const BOOK_LIBRARY_DETAIL_DTO = z.object({
  author: BOOK_AUTHOR_DTO,
  books: z.array(BOOK_DTO),
});
export type BookLibraryDetailDto = z.infer<typeof BOOK_LIBRARY_DETAIL_DTO>;

export const BOOK_BOOK_DETAIL_DTO = z.object({
  book: BOOK_DTO,
  editions: z.array(BOOK_EDITION_DTO),
});
export type BookBookDetailDto = z.infer<typeof BOOK_BOOK_DETAIL_DTO>;

/**
 * A book search hit from OpenLibrary (M7, issue #43). Search answers with
 * works and editions alike; exactly one of workKey/editionKey is set per
 * hit (bare OLIDs, same convention as the library tables). Author names
 * and the first-publish year come from the search index; coverImageUrl is
 * built from the hit's cover id and null when OpenLibrary has no art.
 */
export const BOOK_METADATA_SEARCH_HIT = z.object({
  workKey: z.string().nullable(),
  editionKey: z.string().nullable(),
  title: z.string(),
  /** Empty when the index carries no author names — never invented. */
  authorNames: z.array(z.string()),
  firstPublishYear: z.number().int().nullable(),
  coverImageUrl: z.string().nullable(),
});
export type BookMetadataSearchHit = z.infer<typeof BOOK_METADATA_SEARCH_HIT>;

/** One work under an author's bibliography (M7, issue #43). */
export const BOOK_AUTHOR_WORK_REF = z.object({
  workKey: z.string(),
  title: z.string(),
  coverImageUrl: z.string().nullable(),
});
export type BookAuthorWorkRef = z.infer<typeof BOOK_AUTHOR_WORK_REF>;

/**
 * Full author details from OpenLibrary (M7, issue #43). Birth/death dates
 * are passed through as OpenLibrary stores them ("3 January 1892") —
 * free-form strings, never normalized or guessed, same posture as
 * MusicMetadata.beginDate. `works` is the first page of the bibliography
 * (the provider caps it; pagination is a later slice's concern).
 */
export const BOOK_AUTHOR_METADATA = z.object({
  authorKey: z.string(),
  name: z.string(),
  personalName: z.string().nullable(),
  alternateNames: z.array(z.string()),
  birthDate: z.string().nullable(),
  deathDate: z.string().nullable(),
  works: z.array(BOOK_AUTHOR_WORK_REF),
});
export type BookAuthorMetadata = z.infer<typeof BOOK_AUTHOR_METADATA>;

/**
 * Work-level details from OpenLibrary (M7, issue #43). A work groups the
 * editions of one book; author references are keys only (the work record
 * carries no author names — resolving them would cost one call per author,
 * same posture as MusicMetadataReleaseRef).
 */
export const BOOK_WORK_METADATA = z.object({
  workKey: z.string(),
  title: z.string(),
  /** Parsed from OpenLibrary's free-form first-publish date; null when absent. */
  firstPublishYear: z.number().int().nullable(),
  coverImageUrl: z.string().nullable(),
  authors: z.array(z.object({ authorKey: z.string() })),
});
export type BookWorkMetadata = z.infer<typeof BOOK_WORK_METADATA>;

/**
 * Edition-level details from OpenLibrary (M7, issue #43). An edition is
 * one physical/publishing record (an ISBN); ISBN lists are passed through
 * as stored. publishDate is the free-form string OpenLibrary stores
 * ("2012", "1964"), never normalized.
 */
export const BOOK_EDITION_METADATA = z.object({
  editionKey: z.string(),
  title: z.string(),
  publishDate: z.string().nullable(),
  publishers: z.array(z.string()),
  isbn10: z.array(z.string()),
  isbn13: z.array(z.string()),
  coverImageUrl: z.string().nullable(),
  /** The work this edition belongs to; null when the record omits it. */
  workKey: z.string().nullable(),
  authors: z.array(z.object({ authorKey: z.string() })),
});
export type BookEditionMetadata = z.infer<typeof BOOK_EDITION_METADATA>;

export const ERROR_RESPONSE = z.object({
  error: z.string(),
  message: z.string().optional(),
});
export type ErrorResponse = z.infer<typeof ERROR_RESPONSE>;

/**
 * A wanted-list row with its hierarchy context (issue #46): edition fields
 * plus the author/book names. The JSON is a superset of BOOK_EDITION_DTO,
 * the #45 fields unchanged — the same additive path MUSIC_WANTED_TRACK_DTO
 * took (#42).
 */
export const BOOK_WANTED_EDITION_DTO = BOOK_EDITION_DTO.extend({
  authorName: z.string(),
  bookTitle: z.string(),
});
export type BookWantedEditionDto = z.infer<typeof BOOK_WANTED_EDITION_DTO>;

/**
 * Wanted-list response (M7, issue #45): editions whose stored grade ranks
 * below their author's effective profile cutoff — the books counterpart of
 * the music wanted response (#41). Like music, the movie-shaped `missing`
 * half (monitored books without a file) has no counterpart in this slice,
 * and the rows carry their hierarchy context (#46).
 */
export const BOOK_WANTED_RESPONSE_DTO = z.object({
  upgradeCandidates: z.array(BOOK_WANTED_EDITION_DTO),
});
export type BookWantedResponse = z.infer<typeof BOOK_WANTED_RESPONSE_DTO>;