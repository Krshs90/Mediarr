// Per-module settings wiring (issue #206) — the single source of what the
// shared quality-profile and naming managers need from each module: the API
// surface (#205 normalized the profile routes to
// /api/v1/<module>/quality-profiles), the query keys shared with the module
// pages, the quality vocabulary, the naming format vocabulary and the
// preview-entity resolution. The settings shell derives its module tabs from
// the server module registry intersected with SETTINGS_MODULE_IDS, so #166
// can hide modules without another restructure.
import { api } from '../../lib/api';
import {
  allBookQualities,
  allMusicQualities,
  allQualities,
  BOOK_NAMING_DEFAULT_FORMAT,
  BOOK_NAMING_FORMAT_MAX_LENGTH,
  BOOK_NAMING_PLACEHOLDERS,
  EPISODE_NAMING_DEFAULT_FORMAT,
  EPISODE_NAMING_FORMAT_MAX_LENGTH,
  EPISODE_NAMING_PLACEHOLDERS,
  MOVIE_NAMING_DEFAULT_FORMAT,
  MOVIE_NAMING_FORMAT_MAX_LENGTH,
  MOVIE_NAMING_PLACEHOLDERS,
  MUSIC_NAMING_DEFAULT_FORMAT,
  MUSIC_NAMING_FORMAT_MAX_LENGTH,
  MUSIC_NAMING_PLACEHOLDERS,
  parseBookNamingFormat,
  parseEpisodeNamingFormat,
  parseMovieNamingFormat,
  parseMusicNamingFormat,
} from '@mediarr/shared';
import type {
  BookLibraryListResponse,
  BookQuality,
  BookQualityProfileDto,
  BookQualityProfileRequest,
  EpisodeNamingFormatParse,
  MovieLibraryListResponse,
  MovieQualityProfileDto,
  MusicLibraryListResponse,
  MusicQuality,
  MusicQualityProfileDto,
  MusicQualityProfileRequest,
  QualityProfileRequest,
  TvMissingResponse,
  TvQuality,
  TvQualityProfileDto,
} from '@mediarr/shared';
import { bookFormatLabel } from '../book-helpers';
import { musicFormatLabel } from '../music-helpers';
import { qualityBadgeText } from '../tv-helpers';
import {
  addQuality,
  bookAddQuality,
  bookMoveQuality,
  bookNamingErrorText,
  bookNamingFormatIssueText,
  bookQualityKey,
  bookQualityProfileErrorText,
  bookRemoveQuality,
  episodeNamingErrorText,
  moveQuality,
  musicAddQuality,
  musicMoveQuality,
  musicNamingErrorText,
  musicNamingFormatIssueText,
  musicQualityKey,
  musicQualityProfileErrorText,
  musicRemoveQuality,
  movieNamingErrorText,
  movieNamingFormatIssueText,
  namingFormatIssueText,
  qualityKey,
  qualityProfileErrorText,
  removeQuality,
} from './helpers';

/**
 * The module ids that carry a settings tab. The registry says which modules
 * exist; this list says which of them have web settings — a registered
 * module without an entry here gets no tab even once it is registered
 * (games follows M15 with its own settings).
 */
export const SETTINGS_MODULE_IDS = ['tv', 'movies', 'music', 'books'] as const;

export function hasModuleSettings(moduleId: string): boolean {
  return (SETTINGS_MODULE_IDS as readonly string[]).includes(moduleId);
}

/**
 * Web-only module stubs the visibility setting can hide (#166). Empty
 * since #213 removed the last one — the games stub — until M15 lands the
 * real module; the mechanism stays so a future roadmap stub can be hidden
 * without the server registry knowing it. The visibility API validates id
 * shape, not registry membership; an id the registry does know never
 * appears twice.
 */
export const WEB_ONLY_MODULES: readonly { id: string; name: string }[] = [];

/** Fields every module's quality-profile DTO carries, whatever the allow-list holds. */
export type ProfileFields<TQuality> = {
  id: string;
  name: string;
  /** The seeded default ("Any"); protected from deletion in the editor. */
  isDefault: boolean;
  /** The ordered allow-list; the editor reorders it. */
  qualities: TQuality[];
  upgradeAllowed: boolean;
};

/**
 * Everything the shared profile manager needs for one module. The four
 * modules share the profile shape (#205), not the types: TProfile is the
 * module's DTO, TQuality its allow-list item, TRequest its create/update
 * body.
 */
export type QualityProfilesConfig<
  TProfile extends ProfileFields<TQuality>,
  TQuality,
  TRequest,
> = {
  /** Shared with module-page pickers (e.g. ['quality-profiles'] on TvSeriesDetail). */
  queryKey: readonly string[];
  list: () => Promise<TProfile[]>;
  create: (body: TRequest) => Promise<TProfile>;
  update: (id: string, body: TRequest) => Promise<TProfile>;
  remove: (id: string) => Promise<void>;
  /** Builds the module's typed request body from the editor state. */
  buildRequest: (name: string, qualities: TQuality[], upgradeAllowed: boolean) => TRequest;
  /** Allow-list item identity — the editor's dedupe/reorder key. */
  qualityKey: (quality: TQuality) => string;
  /** Chip label; null renders blank (e.g. an ungradeable TV pair). */
  qualityLabel: (quality: TQuality) => string | null;
  catalogQualities: () => TQuality[];
  addQuality: (list: TQuality[], quality: TQuality) => TQuality[];
  removeQuality: (list: TQuality[], quality: TQuality) => TQuality[];
  moveQuality: (list: TQuality[], index: number, direction: -1 | 1) => TQuality[];
  errorText: (error: unknown) => string;
  description: string;
  /** 'quality' for resolution/source modules, 'format' for music/books. */
  itemNoun: 'quality' | 'format';
  addLabel: string;
  nameInputId: string;
};

/** The subset of every module's naming-preview DTO the editor renders. */
export type NamingPreview = { fileName: string; path: string | null };

/**
 * Everything the shared naming manager needs for one module. All four parse
 * result aliases (EpisodeNamingFormatParse, MovieNamingFormatParse, …) are
 * the same shared type, so the episode one names the contract here.
 */
export type NamingConfig<TLibrary> = {
  queryKey: readonly string[];
  load: () => Promise<{ format: string }>;
  save: (format: string) => Promise<{ format: string }>;
  preview: (entityId: string, format: string) => Promise<NamingPreview>;
  parseFormat: (value: unknown) => EpisodeNamingFormatParse;
  formatIssueText: (issue: EpisodeNamingFormatParse) => string | null;
  maxLength: number;
  placeholders: readonly string[];
  defaultFormat: string;
  errorText: (error: unknown) => string;
  description: string;
  inputId: string;
  previewSource: {
    /** Shares its cache with the module page's library/missing query — free reads. */
    libraryQueryKey: readonly string[];
    loadLibrary: () => Promise<TLibrary>;
    firstEntityId: (library: TLibrary) => string | null;
    /**
     * Music/books resolve the preview through a detail chain (artist→album→
     * track, author→book→edition) because their grids only carry the top
     * level; TV/movies preview the first library item directly.
     */
    resolveEntity?: {
      queryKey: (firstEntityId: string | null) => readonly (string | null)[];
      load: (firstEntityId: string) => Promise<string | null>;
    };
    loadingText: string;
    emptyText: string;
    noFolderText: string;
  };
};

// ---------- Quality profiles ----------
// Descriptions and labels are the strings the four original near-copies
// used verbatim; the wire behavior (error codes, default protection) is
// unchanged from #205.

export const TV_QUALITY_PROFILES: QualityProfilesConfig<
  TvQualityProfileDto,
  TvQuality,
  QualityProfileRequest
> = {
  queryKey: ['quality-profiles'],
  list: api.qualityProfiles,
  create: api.createQualityProfile,
  update: api.updateQualityProfile,
  remove: api.deleteQualityProfile,
  buildRequest: (name, qualities, upgradeAllowed) => ({ name, qualities, upgradeAllowed }),
  qualityKey,
  qualityLabel: qualityBadgeText,
  catalogQualities: allQualities,
  addQuality,
  removeQuality,
  moveQuality,
  errorText: qualityProfileErrorText,
  description:
    'A profile is an ordered allow-list of qualities. Import grading compares each episode against the profile assigned to its series.',
  itemNoun: 'quality',
  addLabel: 'Add quality profile',
  nameInputId: 'profile-name',
};

export const MOVIES_QUALITY_PROFILES: QualityProfilesConfig<
  MovieQualityProfileDto,
  TvQuality,
  QualityProfileRequest
> = {
  queryKey: ['movie-quality-profiles'],
  list: api.movieQualityProfiles,
  create: api.createMovieQualityProfile,
  update: api.updateMovieQualityProfile,
  remove: api.deleteMovieQualityProfile,
  buildRequest: (name, qualities, upgradeAllowed) => ({ name, qualities, upgradeAllowed }),
  qualityKey,
  qualityLabel: qualityBadgeText,
  catalogQualities: allQualities,
  addQuality,
  removeQuality,
  moveQuality,
  errorText: qualityProfileErrorText,
  description:
    'A profile is an ordered allow-list of qualities. Import grading compares each movie against the profile assigned to it.',
  itemNoun: 'quality',
  addLabel: 'Add movie quality profile',
  nameInputId: 'movie-profile-name',
};

export const MUSIC_QUALITY_PROFILES: QualityProfilesConfig<
  MusicQualityProfileDto,
  MusicQuality,
  MusicQualityProfileRequest
> = {
  queryKey: ['music-quality-profiles'],
  list: api.musicQualityProfiles,
  create: api.createMusicQualityProfile,
  update: api.updateMusicQualityProfile,
  remove: api.deleteMusicQualityProfile,
  buildRequest: (name, qualities, upgradeAllowed) => ({ name, qualities, upgradeAllowed }),
  qualityKey: musicQualityKey,
  qualityLabel: (quality) => musicFormatLabel(quality.format),
  catalogQualities: allMusicQualities,
  addQuality: musicAddQuality,
  removeQuality: musicRemoveQuality,
  moveQuality: musicMoveQuality,
  errorText: musicQualityProfileErrorText,
  description:
    'A profile is an ordered allow-list of formats. Import grading compares each track against the profile assigned to its artist.',
  itemNoun: 'format',
  addLabel: 'Add music quality profile',
  nameInputId: 'music-profile-name',
};

export const BOOKS_QUALITY_PROFILES: QualityProfilesConfig<
  BookQualityProfileDto,
  BookQuality,
  BookQualityProfileRequest
> = {
  queryKey: ['book-quality-profiles'],
  list: api.bookQualityProfiles,
  create: api.createBookQualityProfile,
  update: api.updateBookQualityProfile,
  remove: api.deleteBookQualityProfile,
  buildRequest: (name, qualities, upgradeAllowed) => ({ name, qualities, upgradeAllowed }),
  qualityKey: bookQualityKey,
  qualityLabel: (quality) => bookFormatLabel(quality.format),
  catalogQualities: allBookQualities,
  addQuality: bookAddQuality,
  removeQuality: bookRemoveQuality,
  moveQuality: bookMoveQuality,
  errorText: bookQualityProfileErrorText,
  description:
    'A profile is an ordered allow-list of formats. Import grading compares each edition against the profile assigned to its author.',
  itemNoun: 'format',
  addLabel: 'Add book quality profile',
  nameInputId: 'book-profile-name',
};

// ---------- Naming ----------

export const TV_NAMING: NamingConfig<TvMissingResponse> = {
  queryKey: ['episode-naming'],
  load: api.episodeNaming,
  save: api.setEpisodeNaming,
  preview: api.previewEpisodeNaming,
  parseFormat: parseEpisodeNamingFormat,
  formatIssueText: namingFormatIssueText,
  maxLength: EPISODE_NAMING_FORMAT_MAX_LENGTH,
  placeholders: EPISODE_NAMING_PLACEHOLDERS,
  defaultFormat: EPISODE_NAMING_DEFAULT_FORMAT,
  errorText: episodeNamingErrorText,
  description:
    'The filename template for tracked episodes. This configures and previews only — renaming files on disk executes in M10.',
  inputId: 'episode-naming-format',
  previewSource: {
    // The missing list is the smallest stable source and shares its cache
    // with the TV page.
    libraryQueryKey: ['tv', 'missing'],
    loadLibrary: api.tvMissing,
    firstEntityId: (library) => library.episodes[0]?.episodeId ?? null,
    loadingText: 'Loading a tracked episode…',
    emptyText: 'No tracked episodes yet — import a TV library to see a live preview.',
    noFolderText: 'The series has no folder assigned — it previews as the bare filename.',
  },
};

export const MOVIES_NAMING: NamingConfig<MovieLibraryListResponse> = {
  queryKey: ['movie-naming'],
  load: api.movieNaming,
  save: api.setMovieNaming,
  preview: api.previewMovieNaming,
  parseFormat: parseMovieNamingFormat,
  formatIssueText: movieNamingFormatIssueText,
  maxLength: MOVIE_NAMING_FORMAT_MAX_LENGTH,
  placeholders: MOVIE_NAMING_PLACEHOLDERS,
  defaultFormat: MOVIE_NAMING_DEFAULT_FORMAT,
  errorText: movieNamingErrorText,
  description:
    'The filename template for tracked movies. This configures and previews only — renaming files on disk executes in M10.',
  inputId: 'movie-naming-format',
  previewSource: {
    // The library grid is the smallest stable source and shares its cache
    // with the Movies page.
    libraryQueryKey: ['movies', 'library'],
    loadLibrary: api.movieLibrary,
    firstEntityId: (library) => library.movies[0]?.id ?? null,
    loadingText: 'Loading a tracked movie…',
    emptyText: 'No tracked movies yet — import a movie library to see a live preview.',
    noFolderText: 'The movie has no folder assigned — it previews as the bare filename.',
  },
};

export const MUSIC_NAMING: NamingConfig<MusicLibraryListResponse> = {
  queryKey: ['music-naming'],
  load: api.musicNaming,
  save: api.setMusicNaming,
  preview: api.previewMusicNaming,
  parseFormat: parseMusicNamingFormat,
  formatIssueText: musicNamingFormatIssueText,
  maxLength: MUSIC_NAMING_FORMAT_MAX_LENGTH,
  placeholders: MUSIC_NAMING_PLACEHOLDERS,
  defaultFormat: MUSIC_NAMING_DEFAULT_FORMAT,
  errorText: musicNamingErrorText,
  description:
    'The filename template for tracked tracks. This configures and previews only — renaming files on disk executes in M10.',
  inputId: 'music-naming-format',
  previewSource: {
    // The preview needs a tracked track; walk the first artist → first
    // album → first track chain through the detail reads.
    libraryQueryKey: ['music', 'library'],
    loadLibrary: api.musicLibrary,
    firstEntityId: (library) => library.artists[0]?.id ?? null,
    resolveEntity: {
      queryKey: (artistId) => ['music', 'naming-preview-track', artistId],
      load: async (artistId) => {
        const artist = await api.musicArtistDetail(artistId);
        const album = artist.albums[0];
        if (album === undefined) {
          return null;
        }
        const albumDetail = await api.musicAlbumDetail(album.id);
        return albumDetail.tracks[0]?.id ?? null;
      },
    },
    loadingText: 'Loading a tracked track…',
    emptyText: 'No tracked tracks yet — import the music library to see a live preview.',
    noFolderText: 'The artist has no folder assigned — it previews as the bare filename.',
  },
};

export const BOOKS_NAMING: NamingConfig<BookLibraryListResponse> = {
  queryKey: ['books-naming'],
  load: api.bookNaming,
  save: api.setBookNaming,
  preview: api.previewBookNaming,
  parseFormat: parseBookNamingFormat,
  formatIssueText: bookNamingFormatIssueText,
  maxLength: BOOK_NAMING_FORMAT_MAX_LENGTH,
  placeholders: BOOK_NAMING_PLACEHOLDERS,
  defaultFormat: BOOK_NAMING_DEFAULT_FORMAT,
  errorText: bookNamingErrorText,
  description:
    'The filename template for tracked editions. This configures and previews only — renaming files on disk executes in M10.',
  inputId: 'book-naming-format',
  previewSource: {
    // The preview needs a tracked edition; walk the first author → first
    // book → first edition chain through the detail reads.
    libraryQueryKey: ['books', 'library'],
    loadLibrary: api.booksLibrary,
    firstEntityId: (library) => library.authors[0]?.id ?? null,
    resolveEntity: {
      queryKey: (authorId) => ['books', 'naming-preview-edition', authorId],
      load: async (authorId) => {
        const authorDetail = await api.bookAuthorDetail(authorId);
        const book = authorDetail.books[0];
        if (book === undefined) {
          return null;
        }
        const bookDetail = await api.bookDetail(book.id);
        return bookDetail.editions[0]?.id ?? null;
      },
    },
    loadingText: 'Loading a tracked edition…',
    emptyText: 'No tracked editions yet — import the book library to see a live preview.',
    noFolderText: 'The author has no folder assigned — it previews as the bare filename.',
  },
};