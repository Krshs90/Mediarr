import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { MOVIE_FILE_QUALITY } from '@mediarr/shared';
import type {
  MovieCollectionDto,
  MovieCollectionMemberDto,
  MovieDto,
} from '@mediarr/shared';

/**
 * Query surface the module router's library views (issue #36) need: the
 * missing-movie list and the collection grouping. Kept interface-first so
 * the routes are testable without a live Postgres — same pattern as the
 * TV calendar store (#102).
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
  mediaItemId: string | null;
  filePath: string | null;
  /** The jsonb slot: anything until it validates as MOVIE_FILE_QUALITY. */
  quality: unknown;
  createdAt: Date;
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
   * predicate; quality-based upgrade candidates arrive with #37.
   */
  listMissingMovies(): Promise<MovieLibraryRow[]>;
  /** Every collection ordered by name, members ordered by title under it. */
  listCollections(): Promise<MovieCollectionRowWithMovies[]>;
}

/**
 * Serializes the jsonb quality slot: a value that doesn't validate as
 * MOVIE_FILE_QUALITY is ungraded (null), never passed through as garbage —
 * the same rule the TV calendar serializer pins for its quality slot.
 */
export function toMovieDto(row: MovieLibraryRow): MovieDto {
  const graded = MOVIE_FILE_QUALITY.safeParse(row.quality);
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
    mediaItemId: row.mediaItemId,
    filePath: row.filePath,
    quality: graded.success ? graded.data : null,
    createdAt: row.createdAt.toISOString(),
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