import { z } from 'zod';
import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { MOVIE_FILE_QUALITY, QUALITY } from '@mediarr/shared';
import type {
  MovieCollectionDto,
  MovieCollectionMemberDto,
  MovieDto,
  MovieFileQuality,
  MovieLibraryDetailDto,
  MovieLibraryItemDto,
  TvQuality,
} from '@mediarr/shared';

/**
 * Query surface the module router's library views (issues #36–#38) need:
 * the missing-movie list, the wanted/upgrade-candidate inputs, the
 * collection grouping and the library grid/detail surfaces. Kept
 * interface-first so the routes are testable without a live Postgres —
 * same pattern as the TV calendar store (#102).
 */

/** A movies row in full MOVIE_DTO shape; quality stays unknown until serialized. */
export interface MovieLibraryRow {
  id: string;
  tmdbId: number | null;
  title: string;
  sortTitle: string | null;
  overview: string | null;
  posterUrl: string | null;
  year: number | null;
  monitored: boolean;
  path: string | null;
  /** Quality profile (issue #37); null → the default profile. */
  qualityProfileId: string | null;
  mediaItemId: string | null;
  filePath: string | null;
  /** The jsonb slot: anything until it validates as MOVIE_FILE_QUALITY. */
  quality: unknown;
  createdAt: Date;
}

/**
 * A library grid row (#38): the full movie row plus its quality-profile
 * name join. Named "grid" to keep the display join off the base row the
 * wanted/re-grade logic consumes.
 */
export interface MovieGridRow extends MovieLibraryRow {
  /** Null when the movie falls back to the default profile. */
  qualityProfileName: string | null;
}

/** A detail row (#38): the base row plus profile and collection joins. */
export interface MovieDetailRow extends MovieLibraryRow {
  qualityProfileName: string | null;
  /** Null for stand-alone movies (no franchise membership). */
  collectionName: string | null;
}

/**
 * A movie quality-profile row as the module sees it for grading (#37):
 * the jsonb allow-list is validated at the store boundary, so the grading
 * logic downstream never sees raw jsonb.
 */
export interface MovieQualityProfileRow {
  id: string;
  name: string;
  isDefault: boolean;
  qualities: TvQuality[];
  upgradeAllowed: boolean;
}

/** A member movie inside a collection view — display plus file state. */
export interface MovieCollectionMemberRow {
  id: string;
  tmdbId: number | null;
  title: string;
  year: number | null;
  posterUrl: string | null;
  monitored: boolean;
  filePath: string | null;
}

/** A collection row with its members attached. */
export interface MovieCollectionRowWithMovies {
  id: string;
  tmdbId: number;
  name: string;
  monitored: boolean;
  movies: MovieCollectionMemberRow[];
}

export interface MovieLibraryStore {
  /**
   * Monitored movies without a file — the movie counterpart of the TV
   * missing view (#102). Movies have no air dates, so no temporal
   * predicate.
   */
  listMissingMovies(): Promise<MovieLibraryRow[]>;
  /**
   * Monitored movies WITH a file — the re-grade/upgrade-candidate input
   * (#37). The caller grades against the movie's effective profile; this
   * query itself makes no quality judgement.
   */
  listMoviesWithFile(): Promise<MovieLibraryRow[]>;
  /**
   * Every tracked movie with its profile join — the library grid (#38).
   * Unmonitored movies are included: the grid shows the whole library and
   * the monitoring state renders per card.
   */
  listMovies(): Promise<MovieGridRow[]>;
  /** One movie with profile + collection joins (#38); null when absent. */
  getMovie(id: string): Promise<MovieDetailRow | null>;
  /** Every quality profile (#37); the allow-lists are validated here. */
  listQualityProfiles(): Promise<MovieQualityProfileRow[]>;
  /** Every collection ordered by name, members ordered by title under it. */
  listCollections(): Promise<MovieCollectionRowWithMovies[]>;
}

/**
 * Serializes the jsonb quality slot: a value that doesn't validate as
 * MOVIE_FILE_QUALITY is ungraded (null), never passed through as garbage —
 * the same rule the TV calendar serializer pins for its quality slot.
 */
export function parseMovieFileQualityOrNull(value: unknown): MovieFileQuality | null {
  const graded = MOVIE_FILE_QUALITY.safeParse(value);
  return graded.success ? graded.data : null;
}

export function toMovieDto(row: MovieLibraryRow): MovieDto {
  return {
    id: row.id,
    tmdbId: row.tmdbId,
    title: row.title,
    sortTitle: row.sortTitle,
    overview: row.overview,
    posterUrl: row.posterUrl,
    year: row.year,
    monitored: row.monitored,
    path: row.path,
    qualityProfileId: row.qualityProfileId,
    mediaItemId: row.mediaItemId,
    filePath: row.filePath,
    quality: parseMovieFileQualityOrNull(row.quality),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Serializes a grid row (#38) into the shared grid-item DTO shape. */
export function toMovieGridItemDto(row: MovieGridRow): MovieLibraryItemDto {
  return {
    id: row.id,
    title: row.title,
    tmdbId: row.tmdbId,
    year: row.year,
    posterUrl: row.posterUrl,
    monitored: row.monitored,
    qualityProfileId: row.qualityProfileId,
    qualityProfileName: row.qualityProfileName,
    filePath: row.filePath,
    quality: parseMovieFileQualityOrNull(row.quality),
  };
}

/** Serializes a detail row (#38): the full movie DTO plus display joins. */
export function toMovieDetailDto(row: MovieDetailRow): MovieLibraryDetailDto {
  return {
    ...toMovieDto(row),
    qualityProfileName: row.qualityProfileName,
    collectionName: row.collectionName,
  };
}

export function toCollectionMemberDto(row: MovieCollectionMemberRow): MovieCollectionMemberDto {
  return { ...row };
}

export function toMovieCollectionDto(row: MovieCollectionRowWithMovies): MovieCollectionDto {
  return {
    id: row.id,
    tmdbId: row.tmdbId,
    name: row.name,
    monitored: row.monitored,
    movies: row.movies.map(toCollectionMemberDto),
  };
}

const MOVIE_COLUMNS = {
  id: schema.movies.id,
  tmdbId: schema.movies.tmdbId,
  title: schema.movies.title,
  sortTitle: schema.movies.sortTitle,
  overview: schema.movies.overview,
  posterUrl: schema.movies.posterUrl,
  year: schema.movies.year,
  monitored: schema.movies.monitored,
  path: schema.movies.path,
  qualityProfileId: schema.movies.qualityProfileId,
  mediaItemId: schema.movies.mediaItemId,
  filePath: schema.movies.filePath,
  quality: schema.movies.quality,
  createdAt: schema.movies.createdAt,
} as const;

const MEMBER_COLUMNS = {
  id: schema.movies.id,
  tmdbId: schema.movies.tmdbId,
  title: schema.movies.title,
  year: schema.movies.year,
  posterUrl: schema.movies.posterUrl,
  monitored: schema.movies.monitored,
  filePath: schema.movies.filePath,
  collectionId: schema.movies.collectionId,
} as const;

export function createMovieLibraryStore(db: MediarrDb): MovieLibraryStore {
  return {
    async listMissingMovies() {
      return db
        .select(MOVIE_COLUMNS)
        .from(schema.movies)
        .where(
          and(
            eq(schema.movies.monitored, true),
            isNull(schema.movies.mediaItemId),
            isNull(schema.movies.filePath),
          ),
        )
        .orderBy(asc(schema.movies.title));
    },

    async listMoviesWithFile() {
      return db
        .select(MOVIE_COLUMNS)
        .from(schema.movies)
        .where(
          and(eq(schema.movies.monitored, true), isNotNull(schema.movies.filePath)),
        )
        .orderBy(asc(schema.movies.title));
    },

    async listMovies() {
      // Title order matches the TV series grid (#123); the web UI owns any
      // further display ordering.
      return db
        .select({ ...MOVIE_COLUMNS, qualityProfileName: schema.qualityProfiles.name })
        .from(schema.movies)
        // The shared profile table (#205): the join also pins the module,
        // so a cross-module id can never surface another module's name.
        .leftJoin(
          schema.qualityProfiles,
          and(
            eq(schema.movies.qualityProfileId, schema.qualityProfiles.id),
            eq(schema.qualityProfiles.module, 'movies'),
          ),
        )
        .orderBy(asc(schema.movies.title));
    },

    async getMovie(id) {
      const [row] = await db
        .select({
          ...MOVIE_COLUMNS,
          qualityProfileName: schema.qualityProfiles.name,
          collectionName: schema.movieCollections.name,
        })
        .from(schema.movies)
        .leftJoin(
          schema.qualityProfiles,
          and(
            eq(schema.movies.qualityProfileId, schema.qualityProfiles.id),
            eq(schema.qualityProfiles.module, 'movies'),
          ),
        )
        .leftJoin(
          schema.movieCollections,
          eq(schema.movies.collectionId, schema.movieCollections.id),
        )
        .where(eq(schema.movies.id, id))
        .limit(1);
      return row ?? null;
    },

    async listQualityProfiles() {
      const rows = await db
        .select()
        .from(schema.qualityProfiles)
        .where(eq(schema.qualityProfiles.module, 'movies'));
      return rows.map((row) => {
        // Stored rows are always written by the profile service, so a
        // failure here means data corruption, not user error (same stance
        // as the server-side profile service's toDto).
        const parsed = z.array(QUALITY).safeParse(row.qualities);
        if (!parsed.success) {
          throw new Error(`Movie quality profile ${row.id} has invalid stored qualities`);
        }
        return {
          id: row.id,
          name: row.name,
          isDefault: row.isDefault,
          qualities: parsed.data,
          upgradeAllowed: row.upgradeAllowed,
        };
      });
    },

    async listCollections() {
      const collections = await db
        .select({
          id: schema.movieCollections.id,
          tmdbId: schema.movieCollections.tmdbId,
          name: schema.movieCollections.name,
          monitored: schema.movieCollections.monitored,
        })
        .from(schema.movieCollections)
        .orderBy(asc(schema.movieCollections.name));
      const members = await db
        .select(MEMBER_COLUMNS)
        .from(schema.movies)
        .where(isNotNull(schema.movies.collectionId))
        .orderBy(asc(schema.movies.title));
      const byCollection = new Map<string, MovieCollectionMemberRow[]>();
      for (const member of members) {
        const collectionId = member.collectionId;
        if (collectionId === null) continue;
        const list = byCollection.get(collectionId) ?? [];
        list.push({
          id: member.id,
          tmdbId: member.tmdbId,
          title: member.title,
          year: member.year,
          posterUrl: member.posterUrl,
          monitored: member.monitored,
          filePath: member.filePath,
        });
        byCollection.set(collectionId, list);
      }
      return collections.map((collection) => ({
        ...collection,
        movies: byCollection.get(collection.id) ?? [],
      }));
    },
  };
}