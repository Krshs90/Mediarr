/**
 * Library text search behind the MCP search_library tool (issue #217).
 *
 * The tracked libraries have no server-side text search yet — the web UI
 * filters its grids client-side — so this is the first one: parameterized
 * case-insensitive LIKE queries over the title-bearing tables, one per
 * entity type, each capped at the caller's limit. It lives in the MCP
 * subsystem because that is its only consumer; a REST surface that ever
 * needs it should move the queries to a shared home then.
 */
import { eq, ilike, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { LibrarySearchHit, LibrarySearchResponse } from '@mediarr/shared';

/** The modules a library search can cover — the tracked media types. */
export type LibrarySearchModule = 'tv' | 'movies' | 'music' | 'books';

export interface LibrarySearchInput {
  query: string;
  /** Narrow the search to one module; absent searches all four. */
  module?: LibrarySearchModule;
  /** Max hits per entity type. */
  limit: number;
}

export interface LibrarySearch {
  search(input: LibrarySearchInput): Promise<LibrarySearchResponse>;
}

/**
 * Escape the LIKE metacharacters so a query's % and _ stay literal.
 * Drizzle parameterizes the pattern, but LIKE itself still reads the
 * backslash escape PostgreSQL applies by default.
 */
export function escapeLikePattern(query: string): string {
  return query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * How well a title matches: 0 for the whole title, 1 for a prefix, 2 for a
 * match anywhere else. The limit cuts each group after sorting, so without
 * this rank a short title ("It") loses its place to every longer title that
 * happens to contain it and sorts earlier.
 */
export function matchRank(column: AnyColumn, query: string): SQL {
  const literal = escapeLikePattern(query);
  return sql`case when ${ilike(column, literal)} then 0 when ${ilike(column, `${literal}%`)} then 1 else 2 end`;
}

interface HitGroup {
  hits: LibrarySearchHit[];
  truncated: boolean;
}

/** Cuts rows fetched with limit + 1 back to the limit; the extra row proves there was more. */
export function capGroup(hits: LibrarySearchHit[], limit: number): HitGroup {
  return { hits: hits.slice(0, limit), truncated: hits.length > limit };
}

export function createDbLibrarySearch(db: MediarrDb): LibrarySearch {
  return {
    async search({ query, module, limit }) {
      const modules: LibrarySearchModule[] =
        module === undefined ? ['tv', 'movies', 'music', 'books'] : [module];
      const groups = await Promise.all(
        modules.map((mod) => searchModule(db, mod, query, limit)),
      );
      const flat = groups.flat();
      return {
        results: flat.flatMap((group) => group.hits),
        truncated: flat.some((group) => group.truncated),
      };
    },
  };
}

/**
 * One module's hits, grouped by entity type and ordered by match rank, then
 * title, within each group: the top-level entities first (series, movies,
 * artists, authors), then the child entities that carry their parent's name
 * as context.
 */
async function searchModule(
  db: MediarrDb,
  mod: LibrarySearchModule,
  query: string,
  limit: number,
): Promise<HitGroup[]> {
  const pattern = `%${escapeLikePattern(query)}%`;
  switch (mod) {
    case 'tv': {
      const rows = await db
        .select({
          id: schema.tvSeries.id,
          title: schema.tvSeries.title,
          monitored: schema.tvSeries.monitored,
        })
        .from(schema.tvSeries)
        .where(ilike(schema.tvSeries.title, pattern))
        .orderBy(matchRank(schema.tvSeries.title, query), schema.tvSeries.title)
        .limit(limit + 1);
      const hits = rows.map((row): LibrarySearchHit => ({
        module: 'tv',
        type: 'series',
        id: row.id,
        title: row.title,
        context: null,
        year: null,
        monitored: row.monitored,
      }));
      return [capGroup(hits, limit)];
    }
    case 'movies': {
      const rows = await db
        .select({
          id: schema.movies.id,
          title: schema.movies.title,
          year: schema.movies.year,
          monitored: schema.movies.monitored,
        })
        .from(schema.movies)
        .where(ilike(schema.movies.title, pattern))
        .orderBy(matchRank(schema.movies.title, query), schema.movies.title)
        .limit(limit + 1);
      const hits = rows.map((row): LibrarySearchHit => ({
        module: 'movies',
        type: 'movie',
        id: row.id,
        title: row.title,
        context: null,
        year: row.year,
        monitored: row.monitored,
      }));
      return [capGroup(hits, limit)];
    }
    case 'music': {
      const [artists, albums] = await Promise.all([
        db
          .select({
            id: schema.musicArtists.id,
            title: schema.musicArtists.name,
            monitored: schema.musicArtists.monitored,
          })
          .from(schema.musicArtists)
          .where(ilike(schema.musicArtists.name, pattern))
          .orderBy(matchRank(schema.musicArtists.name, query), schema.musicArtists.name)
          .limit(limit + 1),
        db
          .select({
            id: schema.musicAlbums.id,
            title: schema.musicAlbums.title,
            year: schema.musicAlbums.year,
            monitored: schema.musicAlbums.monitored,
            context: schema.musicArtists.name,
          })
          .from(schema.musicAlbums)
          .innerJoin(schema.musicArtists, eq(schema.musicAlbums.artistId, schema.musicArtists.id))
          .where(ilike(schema.musicAlbums.title, pattern))
          .orderBy(matchRank(schema.musicAlbums.title, query), schema.musicAlbums.title)
          .limit(limit + 1),
      ]);
      return [
        capGroup(
          artists.map((row) => ({
            module: 'music' as const,
            type: 'artist' as const,
            id: row.id,
            title: row.title,
            context: null,
            year: null,
            monitored: row.monitored,
          })),
          limit,
        ),
        capGroup(
          albums.map((row) => ({
            module: 'music' as const,
            type: 'album' as const,
            id: row.id,
            title: row.title,
            context: row.context,
            year: row.year,
            monitored: row.monitored,
          })),
          limit,
        ),
      ];
    }
    case 'books': {
      const [authors, books] = await Promise.all([
        db
          .select({
            id: schema.bookAuthors.id,
            title: schema.bookAuthors.name,
            monitored: schema.bookAuthors.monitored,
          })
          .from(schema.bookAuthors)
          .where(ilike(schema.bookAuthors.name, pattern))
          .orderBy(matchRank(schema.bookAuthors.name, query), schema.bookAuthors.name)
          .limit(limit + 1),
        db
          .select({
            id: schema.bookBooks.id,
            title: schema.bookBooks.title,
            year: schema.bookBooks.year,
            monitored: schema.bookBooks.monitored,
            context: schema.bookAuthors.name,
          })
          .from(schema.bookBooks)
          .innerJoin(schema.bookAuthors, eq(schema.bookBooks.authorId, schema.bookAuthors.id))
          .where(ilike(schema.bookBooks.title, pattern))
          .orderBy(matchRank(schema.bookBooks.title, query), schema.bookBooks.title)
          .limit(limit + 1),
      ]);
      return [
        capGroup(
          authors.map((row) => ({
            module: 'books' as const,
            type: 'author' as const,
            id: row.id,
            title: row.title,
            context: null,
            year: null,
            monitored: row.monitored,
          })),
          limit,
        ),
        capGroup(
          books.map((row) => ({
            module: 'books' as const,
            type: 'book' as const,
            id: row.id,
            title: row.title,
            context: row.context,
            year: row.year,
            monitored: row.monitored,
          })),
          limit,
        ),
      ];
    }
  }
}