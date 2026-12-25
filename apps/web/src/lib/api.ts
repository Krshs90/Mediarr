import type {
  BookBookDetailDto,
  BookGrabDto,
  BookGrabListResponse,
  BookGrabRequest,
  BookLibraryDetailDto,
  BookLibraryListResponse,
  BookNamingDto,
  BookNamingPreviewDto,
  BookQualityProfileDto,
  BookQualityProfileRequest,
  BookWantedResponse,
  ChangePasswordRequest,
  ChangeRoleRequest,
  CreateUserRequest,
  DownloadAcquisitionDefaults,
  DownloadAcquisitionDefaultsRequest,
  DownloadClientDto,
  DownloadClientRequest,
  DownloadClientTestResult,
  DownloadImportSettings,
  DownloadImportSettingsRequest,
  EpisodeNamingDto,
  EpisodeNamingPreviewDto,
  HealthResponse,
  IndexerDefinitionDto,
  IndexerDto,
  IndexerRequest,
  IndexerSearchResponse,
  IndexerSolverDto,
  IndexerTestResult,
  LoginRequest,
  MediaLibraryDto,
  MediaServerDto,
  MediaServerRequest,
  MediaServerTestResult,
  ModuleDto,
  ModuleVisibilityRequest,
  ModuleVisibilityResponse,
  MusicAlbumDetailDto,
  MusicGrabDto,
  MusicGrabListResponse,
  MusicGrabRequest,
  MusicLibraryDetailDto,
  MusicLibraryListResponse,
  MusicNamingDto,
  MusicNamingPreviewDto,
  MusicQualityProfileDto,
  MusicQualityProfileRequest,
  MusicWantedResponse,
  MovieGrabDto,
  MovieGrabListResponse,
  MovieGrabRequest,
  MovieLibraryDetailDto,
  MovieLibraryListResponse,
  MovieMetadataSearchHit,
  MovieNamingDto,
  MovieNamingPreviewDto,
  MovieQualityProfileDto,
  MovieWantedResponse,
  QualityProfileRequest,
  RootFolderDto,
  RootFolderRequest,
  SyncJobDto,
  TvCalendarResponse,
  TvFilenameAttributionDto,
  TvGrabDto,
  TvGrabListResponse,
  TvGrabRequest,
  TvMetadataSearchHit,
  TvMissingResponse,
  TvQualityProfileDto,
  TvSeriesDetailDto,
  TvSeriesListResponse,
  UserDto,
} from '@mediarr/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly retryAfterSeconds?: number,
  ) {
    super(`API error ${status}`);
    this.name = 'ApiError';
  }
}

type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

/**
 * Subscribe to API calls the server refused for lack of a live session. The
 * session check itself (/auth/me) does not notify: its caller reads the 401.
 */
export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

const ME_PATH = '/api/v1/auth/me';

/**
 * True for the session check's 401. A 401 alone is not enough: a wrong
 * password (login, change-password) answers 401 invalid_credentials.
 */
function isMissingSession(error: ApiError): boolean {
  const code = (error.body as { error?: unknown } | null)?.error;
  return error.status === 401 && code === 'unauthenticated';
}

function parseRetryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds);
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) {
    const remaining = Math.ceil((dateMs - Date.now()) / 1000);
    return remaining > 0 ? remaining : undefined;
  }
  return undefined;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...init?.headers },
    ...init,
  });
  if (!res.ok) {
    const error = new ApiError(
      res.status,
      await res.json().catch(() => null),
      parseRetryAfterSeconds(res.headers?.get('Retry-After') ?? null),
    );
    if (isMissingSession(error) && path !== ME_PATH) {
      for (const listener of unauthorizedListeners) listener();
    }
    throw error;
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  health: () => request<HealthResponse>('/api/v1/health'),
  me: () => request<{ user: UserDto }>(ME_PATH),
  login: (body: LoginRequest) =>
    request<{ user: UserDto }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logout: () => request<void>('/api/v1/auth/logout', { method: 'POST' }),
  // Rotating the password invalidates every other session server-side; the
  // caller's own session is re-stamped and stays signed in.
  changePassword: (body: ChangePasswordRequest) =>
    request<void>('/api/v1/auth/password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  users: () => request<UserDto[]>('/api/v1/users'),
  createUser: (body: CreateUserRequest) =>
    request<UserDto>('/api/v1/users', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  changeUserRole: (id: string, body: ChangeRoleRequest) =>
    request<UserDto>(`/api/v1/users/${id}/role`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteUser: (id: string) => request<void>(`/api/v1/users/${id}`, { method: 'DELETE' }),
  modules: () => request<ModuleDto[]>('/api/v1/modules'),
  // Module visibility (#166): the global hidden-module list — the web
  // filters its navigation, dashboard cards and settings tabs from it.
  // The GET serves every signed-in user; the PUT is admin-only.
  moduleVisibility: () => request<ModuleVisibilityResponse>('/api/v1/modules/visibility'),
  setModuleVisibility: (body: ModuleVisibilityRequest) =>
    request<ModuleVisibilityResponse>('/api/v1/modules/visibility', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  mediaServers: () => request<MediaServerDto[]>('/api/v1/media-servers'),
  createMediaServer: (body: MediaServerRequest) =>
    request<MediaServerDto>('/api/v1/media-servers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateMediaServer: (id: string, body: MediaServerRequest) =>
    request<MediaServerDto>(`/api/v1/media-servers/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteMediaServer: (id: string) =>
    request<void>(`/api/v1/media-servers/${id}`, { method: 'DELETE' }),
  testMediaServer: (id: string) =>
    request<MediaServerTestResult>(`/api/v1/media-servers/${id}/test`, { method: 'POST' }),
  testMediaServerConfig: (body: MediaServerRequest) =>
    request<MediaServerTestResult>('/api/v1/media-servers/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  libraries: () => request<MediaLibraryDto[]>('/api/v1/libraries'),
  rootFolders: () => request<RootFolderDto[]>('/api/v1/root-folders'),
  createRootFolder: (body: RootFolderRequest) =>
    request<RootFolderDto>('/api/v1/root-folders', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateRootFolder: (id: string, body: RootFolderRequest) =>
    request<RootFolderDto>(`/api/v1/root-folders/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteRootFolder: (id: string) =>
    request<void>(`/api/v1/root-folders/${id}`, { method: 'DELETE' }),
  // Indexer management (M4, issue #80). API keys are write-only: the DTO
  // never carries one, and an update that omits it keeps the stored key.
  indexers: () => request<IndexerDto[]>('/api/v1/indexers'),
  // Built-in scraper definitions (M17 slice D, #244): code-owned and
  // curated — a scraper indexer's definition picker lists these.
  indexerDefinitions: () =>
    request<IndexerDefinitionDto[]>('/api/v1/indexers/definitions'),
  createIndexer: (body: IndexerRequest) =>
    request<IndexerDto>('/api/v1/indexers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateIndexer: (id: string, body: IndexerRequest) =>
    request<IndexerDto>(`/api/v1/indexers/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteIndexer: (id: string) => request<void>(`/api/v1/indexers/${id}`, { method: 'DELETE' }),
  // The probe result is persisted server-side as the row's health.
  testIndexer: (id: string) =>
    request<IndexerTestResult>(`/api/v1/indexers/${id}/test`, { method: 'POST' }),
  // FlareSolverr solver settings (M17 slice E, #245): the optional
  // challenge-solving container for Cloudflare-protected indexers. A null
  // url disables the solver; every request then stays direct.
  indexerSolver: () => request<IndexerSolverDto>('/api/v1/indexers/solver'),
  updateIndexerSolver: (url: string | null) =>
    request<IndexerSolverDto>('/api/v1/indexers/solver', {
      method: 'PUT',
      body: JSON.stringify({ url }),
    }),
  // Download-client management (M10, issue #33): admin-only torrent-client
  // configuration. Passwords are write-only — the DTO never carries one, and
  // an update that omits the pair keeps the stored credential. Probe results
  // are persisted server-side as the row's health.
  downloadClients: () => request<DownloadClientDto[]>('/api/v1/download-clients'),
  createDownloadClient: (body: DownloadClientRequest) =>
    request<DownloadClientDto>('/api/v1/download-clients', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateDownloadClient: (id: string, body: DownloadClientRequest) =>
    request<DownloadClientDto>(`/api/v1/download-clients/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteDownloadClient: (id: string) =>
    request<void>(`/api/v1/download-clients/${id}`, { method: 'DELETE' }),
  testDownloadClient: (id: string) =>
    request<DownloadClientTestResult>(`/api/v1/download-clients/${id}/test`, { method: 'POST' }),
  // Tests an unsaved configuration without persisting anything.
  testDownloadClientConfig: (body: DownloadClientRequest) =>
    request<DownloadClientTestResult>('/api/v1/download-clients/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  // Acquisition defaults (issue #33): the per-module default download client
  // and category. GET returns the effective settings (unset categories read
  // as their module id); PUT is partial — null clears.
  downloadClientDefaults: () =>
    request<DownloadAcquisitionDefaults>('/api/v1/download-clients/defaults'),
  setDownloadClientDefaults: (body: DownloadAcquisitionDefaultsRequest) =>
    request<DownloadAcquisitionDefaults>('/api/v1/download-clients/defaults', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  // Download-import settings (issue #32; the UI lands with #33).
  downloadImportSettings: () =>
    request<DownloadImportSettings>('/api/v1/download-imports/settings'),
  setDownloadImportSettings: (body: DownloadImportSettingsRequest) =>
    request<DownloadImportSettings>('/api/v1/download-imports/settings', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  // Sync triggers answer 202 with the job that will run; repeated triggers
  // for the same target deduplicate server-side via BullMQ jobIds.
  triggerLibrarySync: (id: string) =>
    request<SyncJobDto>(`/api/v1/libraries/${id}/sync`, { method: 'POST' }),
  triggerMediaServerSync: (id: string) =>
    request<SyncJobDto>(`/api/v1/media-servers/${id}/sync`, { method: 'POST' }),
  // TV calendar + missing episodes (issue #102/#104); bounds are YYYY-MM-DD.
  tvCalendar: (start: string, end: string) =>
    request<TvCalendarResponse>(
      `/api/v1/modules/tv/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`,
    ),
  tvMissing: () => request<TvMissingResponse>('/api/v1/modules/tv/missing'),
  // Series library grid (issue #124).
  tvSeries: () => request<TvSeriesListResponse>('/api/v1/modules/tv/series'),
  // Series detail + management (issue #125). The detail read and the TMDB
  // search are user-scoped (module router); the three mutations are
  // admin-only under /api/v1/tv. Identify conflicts answer 409 with
  // already_matched / tmdb_id_conflict; a null profileId resets the series
  // to the seeded default profile.
  tvSeriesDetail: (id: string) =>
    request<TvSeriesDetailDto>(`/api/v1/modules/tv/series/${encodeURIComponent(id)}`),
  tvMetadataSearch: (q: string) =>
    request<TvMetadataSearchHit[]>(
      `/api/v1/modules/tv/metadata/search?q=${encodeURIComponent(q)}`,
    ),
  // Release search across the configured indexers (M4 #78, UI in #140);
  // the module routes it at mediaType 'tv' server-side.
  tvReleasesSearch: (q: string, limit?: number) =>
    request<IndexerSearchResponse>(
      `/api/v1/modules/tv/releases/search?q=${encodeURIComponent(q)}` +
        (limit === undefined ? '' : `&limit=${limit}`),
    ),
  // TV grabs (issue #29): push a release from the search into the module's
  // acquisition-default download client, and read the series' grab history.
  // Both admin-only under /api/v1/tv; the grab answers 400 not_grabbable
  // for links no torrent client can take (NZB, comments pages) and 400
  // no_default_client when no TV client is configured.
  tvGrabRelease: (body: TvGrabRequest) =>
    request<TvGrabDto>('/api/v1/tv/grabs', { method: 'POST', body: JSON.stringify(body) }),
  tvSeriesGrabs: (seriesId: string) =>
    request<TvGrabListResponse>(
      `/api/v1/tv/grabs?seriesId=${encodeURIComponent(seriesId)}`,
    ),
  setSeriesMonitored: (id: string, monitored: boolean) =>
    request<{ seriesId: string; monitored: boolean }>(
      `/api/v1/tv/series/${encodeURIComponent(id)}/monitored`,
      { method: 'PUT', body: JSON.stringify({ monitored }) },
    ),
  // The replace flag (issues #131/#132) opts an already-matched series into
  // a replacement; absent/false keeps the 409 already_matched default. The
  // response carries purged/retained episode counts from a replacement
  // (always 0 on the plain-identify paths).
  identifySeriesTmdbId: (id: string, tmdbId: number, replace?: boolean) =>
    request<{ seriesId: string; tmdbId: number; purged: number; retained: number }>(
      `/api/v1/tv/series/${encodeURIComponent(id)}/tmdb-id`,
      { method: 'PUT', body: JSON.stringify({ tmdbId, replace }) },
    ),
  setSeriesQualityProfile: (id: string, profileId: string | null) =>
    request<{ seriesId: string; profileId: string | null }>(
      `/api/v1/tv/series/${encodeURIComponent(id)}/quality-profile`,
      { method: 'PUT', body: JSON.stringify({ profileId }) },
    ),
  // Movie library (issue #38): the grid, detail and wanted reads on the
  // module router — user-scoped like the TV series reads. The movie
  // metadata search feeds the identify panel on the detail page.
  movieLibrary: () => request<MovieLibraryListResponse>('/api/v1/modules/movies/library'),
  movieLibraryDetail: (id: string) =>
    request<MovieLibraryDetailDto>(`/api/v1/modules/movies/library/${encodeURIComponent(id)}`),
  movieWanted: () => request<MovieWantedResponse>('/api/v1/modules/movies/wanted'),
  movieMetadataSearch: (q: string) =>
    request<MovieMetadataSearchHit[]>(
      `/api/v1/modules/movies/metadata/search?q=${encodeURIComponent(q)}`,
    ),
  // Release search through the module router at mediaType 'movies' — the
  // shared category map (#38) decides which indexer categories contribute.
  movieReleasesSearch: (q: string, limit?: number) =>
    request<IndexerSearchResponse>(
      `/api/v1/modules/movies/releases/search?q=${encodeURIComponent(q)}` +
        (limit === undefined ? '' : `&limit=${limit}`),
    ),
  // Movie grabs (issue #145): push a release from the search into the
  // module's acquisition-default download client, and read the movie's
  // grab history. Both admin-only under /api/v1/movies; the same error
  // vocabulary as the TV grabs (#29) — 400 not_grabbable for links no
  // torrent client can take, 400 no_default_client when no movie client
  // is configured.
  movieGrabRelease: (body: MovieGrabRequest) =>
    request<MovieGrabDto>('/api/v1/movies/grabs', { method: 'POST', body: JSON.stringify(body) }),
  movieGrabs: (movieId: string) =>
    request<MovieGrabListResponse>(
      `/api/v1/movies/grabs?movieId=${encodeURIComponent(movieId)}`,
    ),
  // Movie management (issue #38): admin-only mutations under /api/v1/movies.
  // Identify replaces a wrong match directly — movies are flat, so there is
  // no replace flag (contrast identifySeriesTmdbId); a 409 tmdb_id_conflict
  // means another movie holds the id.
  setMovieMonitored: (id: string, monitored: boolean) =>
    request<{ movieId: string; monitored: boolean }>(
      `/api/v1/movies/${encodeURIComponent(id)}/monitored`,
      { method: 'PUT', body: JSON.stringify({ monitored }) },
    ),
  identifyMovieTmdbId: (id: string, tmdbId: number) =>
    request<{ movieId: string; tmdbId: number }>(
      `/api/v1/movies/${encodeURIComponent(id)}/tmdb-id`,
      { method: 'PUT', body: JSON.stringify({ tmdbId }) },
    ),
  setMovieQualityProfile: (id: string, profileId: string | null) =>
    request<{ movieId: string; profileId: string | null }>(
      `/api/v1/movies/${encodeURIComponent(id)}/quality-profile`,
      { method: 'PUT', body: JSON.stringify({ profileId }) },
    ),
  // Movie quality profiles (issue #37) + movie naming (issue #37): the
  // settings sections for both land with issue #38. The movie naming
  // preview accepts an in-progress format override like the episode one.
  movieQualityProfiles: () => request<MovieQualityProfileDto[]>('/api/v1/movies/quality-profiles'),
  createMovieQualityProfile: (body: QualityProfileRequest) =>
    request<MovieQualityProfileDto>('/api/v1/movies/quality-profiles', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateMovieQualityProfile: (id: string, body: QualityProfileRequest) =>
    request<MovieQualityProfileDto>(`/api/v1/movies/quality-profiles/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteMovieQualityProfile: (id: string) =>
    request<void>(`/api/v1/movies/quality-profiles/${id}`, { method: 'DELETE' }),
  movieNaming: () => request<MovieNamingDto>('/api/v1/movies/naming'),
  setMovieNaming: (format: string) =>
    request<MovieNamingDto>('/api/v1/movies/naming', {
      method: 'PUT',
      body: JSON.stringify({ format }),
    }),
  previewMovieNaming: (movieId: string, format?: string) =>
    request<MovieNamingPreviewDto>('/api/v1/movies/naming/preview', {
      method: 'POST',
      body: JSON.stringify(format === undefined ? { movieId } : { movieId, format }),
    }),
  // Music library (issue #42): the artist grid, the artist/album detail
  // reads and the wanted list on the module router — user-scoped like the
  // TV and movies reads. Release search goes through the module router at
  // mediaType 'music'; the shared category map (#42) decides which indexer
  // categories contribute.
  musicLibrary: () => request<MusicLibraryListResponse>('/api/v1/modules/music/library'),
  musicArtistDetail: (artistId: string) =>
    request<MusicLibraryDetailDto>(
      `/api/v1/modules/music/library/${encodeURIComponent(artistId)}`,
    ),
  musicAlbumDetail: (albumId: string) =>
    request<MusicAlbumDetailDto>(`/api/v1/modules/music/albums/${encodeURIComponent(albumId)}`),
  musicWanted: () => request<MusicWantedResponse>('/api/v1/modules/music/wanted'),
  musicReleasesSearch: (q: string, limit?: number) =>
    request<IndexerSearchResponse>(
      `/api/v1/modules/music/releases/search?q=${encodeURIComponent(q)}` +
        (limit === undefined ? '' : `&limit=${limit}`),
    ),
  // Music grabs (#161): the manual half of the music acquisition chain —
  // push a release from the search into the module's acquisition-default
  // download client, and read the album's grab history. Admin-only under
  // /api/v1/music; the same error vocabulary as the movie grabs (#145).
  musicGrabRelease: (body: MusicGrabRequest) =>
    request<MusicGrabDto>('/api/v1/music/grabs', { method: 'POST', body: JSON.stringify(body) }),
  musicGrabs: (albumId: string) =>
    request<MusicGrabListResponse>(
      `/api/v1/music/grabs?albumId=${encodeURIComponent(albumId)}`,
    ),
  // Music management (issue #42): admin-only mutations under /api/v1/music.
  // The monitored toggles cover artists and albums (Lidarr monitors at both
  // levels); music has no manual-identify flow — MBID matching happens
  // during library import (#160).
  setArtistMonitored: (artistId: string, monitored: boolean) =>
    request<{ artistId: string; monitored: boolean }>(
      `/api/v1/music/artists/${encodeURIComponent(artistId)}/monitored`,
      { method: 'PUT', body: JSON.stringify({ monitored }) },
    ),
  setAlbumMonitored: (albumId: string, monitored: boolean) =>
    request<{ albumId: string; monitored: boolean }>(
      `/api/v1/music/albums/${encodeURIComponent(albumId)}/monitored`,
      { method: 'PUT', body: JSON.stringify({ monitored }) },
    ),
  // A null profileId resets the artist to the seeded default profile; the
  // assignment re-grades the library server-side (#41).
  setArtistQualityProfile: (artistId: string, profileId: string | null) =>
    request<{ artistId: string; profileId: string | null }>(
      `/api/v1/music/${encodeURIComponent(artistId)}/quality-profile`,
      { method: 'PUT', body: JSON.stringify({ profileId }) },
    ),
  // Music quality profiles (issue #41) + music naming (issue #41): the
  // settings sections for both land with issue #42. The music naming
  // preview accepts an in-progress format override like the movie one.
  musicQualityProfiles: () => request<MusicQualityProfileDto[]>('/api/v1/music/quality-profiles'),
  createMusicQualityProfile: (body: MusicQualityProfileRequest) =>
    request<MusicQualityProfileDto>('/api/v1/music/quality-profiles', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateMusicQualityProfile: (id: string, body: MusicQualityProfileRequest) =>
    request<MusicQualityProfileDto>(`/api/v1/music/quality-profiles/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteMusicQualityProfile: (id: string) =>
    request<void>(`/api/v1/music/quality-profiles/${id}`, { method: 'DELETE' }),
  musicNaming: () => request<MusicNamingDto>('/api/v1/music/naming'),
  setMusicNaming: (format: string) =>
    request<MusicNamingDto>('/api/v1/music/naming', {
      method: 'PUT',
      body: JSON.stringify({ format }),
    }),
  previewMusicNaming: (trackId: string, format?: string) =>
    request<MusicNamingPreviewDto>('/api/v1/music/naming/preview', {
      method: 'POST',
      body: JSON.stringify(format === undefined ? { trackId } : { trackId, format }),
    }),
  // Books library (issue #46): the author grid, the author/book detail
  // reads and the wanted list on the module router — user-scoped like the
  // TV, movies and music reads. Release search goes through the module
  // router at mediaType 'books'; the shared category map (#46) decides
  // which indexer categories contribute.
  booksLibrary: () => request<BookLibraryListResponse>('/api/v1/modules/books/library'),
  bookAuthorDetail: (authorId: string) =>
    request<BookLibraryDetailDto>(
      `/api/v1/modules/books/library/${encodeURIComponent(authorId)}`,
    ),
  bookDetail: (bookId: string) =>
    request<BookBookDetailDto>(`/api/v1/modules/books/books/${encodeURIComponent(bookId)}`),
  bookWanted: () => request<BookWantedResponse>('/api/v1/modules/books/wanted'),
  bookReleasesSearch: (q: string, limit?: number) =>
    request<IndexerSearchResponse>(
      `/api/v1/modules/books/releases/search?q=${encodeURIComponent(q)}` +
        (limit === undefined ? '' : `&limit=${limit}`),
    ),
  // Books grabs (#176): the manual half of the books acquisition chain —
  // push a release from the search into the module's acquisition-default
  // download client, and read the book's grab history. Admin-only under
  // /api/v1/books; the same error vocabulary as the music grabs (#161).
  bookGrabRelease: (body: BookGrabRequest) =>
    request<BookGrabDto>('/api/v1/books/grabs', { method: 'POST', body: JSON.stringify(body) }),
  bookGrabs: (bookId: string) =>
    request<BookGrabListResponse>(`/api/v1/books/grabs?bookId=${encodeURIComponent(bookId)}`),
  // Books management (issue #46): admin-only mutations under /api/v1/books.
  // The monitored toggles cover authors and books (Readarr monitors at both
  // levels); books have no manual-identify flow — OpenLibrary matching
  // happens during library import (#175).
  setAuthorMonitored: (authorId: string, monitored: boolean) =>
    request<{ authorId: string; monitored: boolean }>(
      `/api/v1/books/authors/${encodeURIComponent(authorId)}/monitored`,
      { method: 'PUT', body: JSON.stringify({ monitored }) },
    ),
  setBookMonitored: (bookId: string, monitored: boolean) =>
    request<{ bookId: string; monitored: boolean }>(
      `/api/v1/books/books/${encodeURIComponent(bookId)}/monitored`,
      { method: 'PUT', body: JSON.stringify({ monitored }) },
    ),
  // A null profileId resets the author to the seeded default profile; the
  // assignment re-grades the library server-side (#45).
  setAuthorQualityProfile: (authorId: string, profileId: string | null) =>
    request<{ authorId: string; profileId: string | null }>(
      `/api/v1/books/${encodeURIComponent(authorId)}/quality-profile`,
      { method: 'PUT', body: JSON.stringify({ profileId }) },
    ),
  // Books quality profiles (issue #45) + books naming (issue #45): the
  // settings sections for both land with issue #46. The books naming
  // preview accepts an in-progress format override like the music one.
  bookQualityProfiles: () => request<BookQualityProfileDto[]>('/api/v1/books/quality-profiles'),
  createBookQualityProfile: (body: BookQualityProfileRequest) =>
    request<BookQualityProfileDto>('/api/v1/books/quality-profiles', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateBookQualityProfile: (id: string, body: BookQualityProfileRequest) =>
    request<BookQualityProfileDto>(`/api/v1/books/quality-profiles/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteBookQualityProfile: (id: string) =>
    request<void>(`/api/v1/books/quality-profiles/${id}`, { method: 'DELETE' }),
  bookNaming: () => request<BookNamingDto>('/api/v1/books/naming'),
  setBookNaming: (format: string) =>
    request<BookNamingDto>('/api/v1/books/naming', {
      method: 'PUT',
      body: JSON.stringify({ format }),
    }),
  previewBookNaming: (editionId: string, format?: string) =>
    request<BookNamingPreviewDto>('/api/v1/books/naming/preview', {
      method: 'POST',
      body: JSON.stringify(format === undefined ? { editionId } : { editionId, format }),
    }),
  // Quality profiles (issue #109) + episode naming (issue #111); the settings
  // UI for both lands with issue #112. The preview accepts an in-progress
  // format override so the editor can render live without storing anything.
  qualityProfiles: () => request<TvQualityProfileDto[]>('/api/v1/tv/quality-profiles'),
  createQualityProfile: (body: QualityProfileRequest) =>
    request<TvQualityProfileDto>('/api/v1/tv/quality-profiles', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateQualityProfile: (id: string, body: QualityProfileRequest) =>
    request<TvQualityProfileDto>(`/api/v1/tv/quality-profiles/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteQualityProfile: (id: string) =>
    request<void>(`/api/v1/tv/quality-profiles/${id}`, { method: 'DELETE' }),
  episodeNaming: () => request<EpisodeNamingDto>('/api/v1/tv/naming'),
  setEpisodeNaming: (format: string) =>
    request<EpisodeNamingDto>('/api/v1/tv/naming', {
      method: 'PUT',
      body: JSON.stringify({ format }),
    }),
  previewEpisodeNaming: (episodeId: string, format?: string) =>
    request<EpisodeNamingPreviewDto>('/api/v1/tv/naming/preview', {
      method: 'POST',
      body: JSON.stringify(format === undefined ? { episodeId } : { episodeId, format }),
    }),
  // Filename→series attribution opt-in (issue #98); the settings UI lands
  // with issue #120. The import worker reads it per run — changes apply to
  // the next import without a restart.
  filenameAttribution: () =>
    request<TvFilenameAttributionDto>('/api/v1/tv/filename-attribution'),
  setFilenameAttribution: (enabled: boolean) =>
    request<TvFilenameAttributionDto>('/api/v1/tv/filename-attribution', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),
};