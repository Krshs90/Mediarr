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
import { eq, ilike } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { LibrarySearchHit } from '@mediarr/shared';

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
  search(input: LibrarySearchInput): Promise<LibrarySearchHit[]>;
}

/**
 * Escape the LIKE metacharacters so a query's % and _ stay literal.
 * Drizzle parameterizes the pattern, but LIKE itself still reads the
 * backslash escape PostgreSQL applies by default.
 */
export function escapeLikePattern(query: string): string {
  return query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function createDbLibrarySearch(db: MediarrDb): LibrarySearch {
  return {
    async search({ query, module, limit }) {
      const pattern = `%${escapeLikePattern(query)}%`;
      const modules: LibrarySearchModule[] =
        module === undefined ? ['tv', 'movies', 'music', 'books'] : [module];
      const groups = await Promise.all(
        modules.map((mod) => searchModule(db, mod, pattern, limit)),
      );
      return groups.flat();
    },
  };
}

/**
 * One module's hits, grouped by entity type and title-ordered within each
 * group: the top-level entities first (series, movies, artists, authors),
 * then the child entities that carry their parent's name as context.
 */
async function searchModule(
  db: MediarrDb,
  mod: LibrarySearchModule,
  pattern: string,
  limit: number,
): Promise<LibrarySearchHit[]> {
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
        .orderBy(schema.tvSeries.title)
        .limit(limit);
      return rows.map((row) => ({
        module: 'tv',
        type: 'series',
        id: row.id,
        title: row.title,
        context: null,
        year: null,
        monitored: row.monitored,
      }));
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
        .orderBy(schema.movies.title)
        .limit(limit);
      return rows.map((row) => ({
        module: 'movies',
        type: 'movie',
        id: row.id,
        title: row.title,
        context: null,
        year: row.year,
        monitored: row.monitored,
      }));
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
          .orderBy(schema.musicArtists.name)
          .limit(limit),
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
          .orderBy(schema.musicAlbums.title)
          .limit(limit),
      ]);
      return [
        ...artists.map((row) => ({
          module: 'music' as const,
          type: 'artist' as const,
          id: row.id,
          title: row.title,
          context: null,
          year: null,
          monitored: row.monitored,
        })),
        ...albums.map((row) => ({
          module: 'music' as const,
          type: 'album' as const,
          id: row.id,
          title: row.title,
          context: row.context,
          year: row.year,
          monitored: row.monitored,
        })),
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
          .orderBy(schema.bookAuthors.name)
          .limit(limit),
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
          .orderBy(schema.bookBooks.title)
          .limit(limit),
      ]);
      return [
        ...authors.map((row) => ({
          module: 'books' as const,
          type: 'author' as const,
          id: row.id,
          title: row.title,
          context: null,
          year: null,
          monitored: row.monitored,
        })),
        ...books.map((row) => ({
          module: 'books' as const,
          type: 'book' as const,
          id: row.id,
          title: row.title,
          context: row.context,
          year: row.year,
          monitored: row.monitored,
        })),
      ];
    }
  }
}