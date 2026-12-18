import { z } from 'zod';
import {
  allBookQualities,
  allMusicQualities,
  allQualities,
  BOOK_QUALITY,
  MUSIC_QUALITY,
  QUALITY,
  type BookQuality,
  type MusicQuality,
  type TvQuality,
} from '@mediarr/shared';

/**
 * Per-module definitions for the shared quality-profile factory (issue
 * #205). The four media modules differ in exactly four ways — the quality
 * criteria vocabulary, the duplicate-detection key, the static code the
 * assignment answers when its entity is gone, and the per-item assignment
 * route — so the store/service/routes are parameterized by one of these
 * per module instead of duplicated per directory.
 */
export type QualityProfileModuleId = 'tv' | 'movies' | 'music' | 'books';

/** The entity-id param the per-item assignment route carries (#109/#37/#41/#45). */
export type QualityProfileEntityIdKey = 'seriesId' | 'movieId' | 'artistId' | 'authorId';

/** The static 404 code the assignment answers when the entity is gone. */
export type QualityProfileEntityNotFoundCode =
  | 'series_not_found'
  | 'movie_not_found'
  | 'artist_not_found'
  | 'author_not_found';

// K defaults to the full union so quality-agnostic helpers can name the
// definition without caring which entity the module assigns.
export interface QualityProfileModuleDefinition<
  Q,
  K extends QualityProfileEntityIdKey = QualityProfileEntityIdKey,
> {
  moduleId: QualityProfileModuleId;
  /**
   * The module's quality-criteria schema from @mediarr/shared — what the
   * stored/requested `qualities` allow-list must satisfy. Video modules
   * share QUALITY (resolution/source pairs); music (#41) and books (#45)
   * grade on format.
   */
  qualitySchema: z.ZodType<Q>;
  /** Every catalog combination, best first — the seeded "Any" profile's list. */
  allQualities: () => Q[];
  /** Duplicate-detection key: resolution/source pairs for video, bare format otherwise. */
  qualityKey: (quality: Q) => string;
  /**
   * Static code the assignment route/service answers when the target entity
   * is gone — the web error mappers key off these exact strings.
   */
  entityNotFoundCode: QualityProfileEntityNotFoundCode;
  /**
   * The assignment entity's id param name, which is also the key the
   * assignment response echoes the id under (the web contract, #109 et al).
   */
  entityIdKey: K;
  /**
   * The per-item assignment router path, relative to the module prefix
   * (/tv, /movies, /music, /books). TV nests it under /series (#109); the
   * other modules hang it off the entity id directly (#37/#41/#45). The
   * leading slash is part of the value: express 5 routers only match
   * paths registered with one.
   */
  assignmentRoutePath: string;
}

/** TV (issue #109): resolution/source pairs, per-series assignment. */
export const TV_MODULE: QualityProfileModuleDefinition<TvQuality, 'seriesId'> = {
  moduleId: 'tv',
  qualitySchema: QUALITY,
  allQualities,
  qualityKey: (quality) => `${quality.resolution}/${quality.source}`,
  entityNotFoundCode: 'series_not_found',
  entityIdKey: 'seriesId',
  assignmentRoutePath: '/series/:seriesId/quality-profile',
};

/** Movies (issue #37): the TV video vocabulary, per-movie assignment. */
export const MOVIES_MODULE: QualityProfileModuleDefinition<TvQuality, 'movieId'> = {
  moduleId: 'movies',
  qualitySchema: QUALITY,
  allQualities,
  qualityKey: (quality) => `${quality.resolution}/${quality.source}`,
  entityNotFoundCode: 'movie_not_found',
  entityIdKey: 'movieId',
  assignmentRoutePath: '/:movieId/quality-profile',
};

/** Music (issue #41): format allow-list, per-artist assignment (Lidarr). */
export const MUSIC_MODULE: QualityProfileModuleDefinition<MusicQuality, 'artistId'> = {
  moduleId: 'music',
  qualitySchema: MUSIC_QUALITY,
  allQualities: allMusicQualities,
  qualityKey: (quality) => quality.format,
  entityNotFoundCode: 'artist_not_found',
  entityIdKey: 'artistId',
  assignmentRoutePath: '/:artistId/quality-profile',
};

/** Books (issue #45): format allow-list, per-author assignment (Readarr). */
export const BOOKS_MODULE: QualityProfileModuleDefinition<BookQuality, 'authorId'> = {
  moduleId: 'books',
  qualitySchema: BOOK_QUALITY,
  allQualities: allBookQualities,
  qualityKey: (quality) => quality.format,
  entityNotFoundCode: 'author_not_found',
  entityIdKey: 'authorId',
  assignmentRoutePath: '/:authorId/quality-profile',
};