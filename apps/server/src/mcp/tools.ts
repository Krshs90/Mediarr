/**
 * MCP read tools (issue #217, M16 slice C): the read-only surface agents
 * use before any mutation — library search and detail, the TV calendar and
 * missing views, provider metadata search, and the indexer release
 * fan-out. Mutations (the add-new and manage tools) land with slices D/E.
 *
 * Two disciplines carry over from the REST routes: every success validates
 * against a shared DTO before serializing, and every failure answers a
 * static reason code in an isError result. The second is load-bearing — the
 * SDK turns a thrown handler error into a tool error carrying error.message
 * verbatim, which would leak internals to the agent — so every tool runs
 * behind a guard that logs and answers internal_error for anything that
 * escapes its known-error mapping.
 *
 * Deps are injected (module stores, metadata providers, the library search,
 * the indexer fan-out) — the same seam pattern the module routers use — so
 * tests run the tools against fakes. The stateless endpoint builds a fresh
 * McpServer per request and registers these tools on each; the deps
 * themselves are stateless and built once by app.ts.
 */
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { IndexerSearch } from '@mediarr/module-api';
import {
  BOOK_BOOK_DETAIL_DTO,
  BOOK_LIBRARY_DETAIL_DTO,
  BOOK_METADATA_SEARCH_HIT,
  LIBRARY_SEARCH_RESPONSE,
  MCP_CALENDAR_RESPONSE,
  MCP_MISSING_RESPONSE,
  MCP_RELEASE_SEARCH_RESPONSE,
  MOVIE_LIBRARY_DETAIL_DTO,
  MOVIE_METADATA_SEARCH_HIT,
  MUSIC_ALBUM_DETAIL_DTO,
  MUSIC_LIBRARY_DETAIL_DTO,
  MUSIC_METADATA_SEARCH_HIT,
  TV_METADATA_SEARCH_HIT,
  TV_SERIES_DETAIL_DTO,
  type IndexerRelease,
} from '@mediarr/shared';
import {
  parseCalendarWindow,
  toCalendarEpisodeDto,
  toSeriesDetailDto,
  TvMetadataError,
  type TvCalendarStore,
  type TvMetadataProvider,
  type TvSeriesStore,
} from '@mediarr/module-tv';
import {
  MovieMetadataError,
  toMovieDetailDto,
  type MovieLibraryStore,
  type MovieMetadataProvider,
} from '@mediarr/module-movies';
import {
  MusicMetadataError,
  toMusicAlbumDto,
  toMusicArtistDto,
  toMusicTrackDto,
  type MusicLibraryStore,
  type MusicMetadataProvider,
} from '@mediarr/module-music';
import {
  BooksMetadataError,
  type BooksLibraryStore,
  type BooksMetadataProvider,
} from '@mediarr/module-books';
import type { Logger } from '../lib/logger.js';
import type { LibrarySearch } from './library-search.js';

export interface McpToolDeps {
  librarySearch: LibrarySearch;
  tvSeriesStore: Pick<TvSeriesStore, 'getSeriesDetail'>;
  tvCalendarStore: Pick<TvCalendarStore, 'listEpisodesInWindow' | 'listMissingEpisodes'>;
  movieLibraryStore: Pick<MovieLibraryStore, 'getMovie'>;
  musicLibraryStore: Pick<MusicLibraryStore, 'getArtistWithAlbums' | 'getAlbumWithTracks'>;
  booksLibraryStore: Pick<BooksLibraryStore, 'getAuthorWithBooks' | 'getBookWithEditions'>;
  /** Null without a TMDB API key — the tv/movies metadata tools then answer provider_not_configured. */
  tvMetadataProvider: TvMetadataProvider | null;
  movieMetadataProvider: MovieMetadataProvider | null;
  musicMetadataProvider: MusicMetadataProvider;
  booksMetadataProvider: BooksMetadataProvider;
  /** The module-capability indexer fan-out; absent when the server wires none. */
  indexerSearch?: IndexerSearch;
  logger: Logger;
}

/**
 * A tool as the endpoint registers it: name, agent-facing description, the
 * zod raw shape the SDK converts to the JSON inputSchema, and the handler.
 * The handler re-parses its args with the same schema — the SDK's protocol
 * validation already ran, and the re-parse is what types the internals (and
 * keeps direct calls in tests honest).
 */
export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema?: z.ZodRawShape;
  run(args: Record<string, unknown>): Promise<CallToolResult>;
}

/**
 * The static reason codes tools answer with — the REST error envelope's
 * discipline. The metadata-provider unions ride along so a provider failure
 * reaches the agent as the same code the module routes answer.
 */
type ToolErrorCode =
  | 'not_found'
  | 'provider_not_configured'
  | 'indexer_search_unavailable'
  | 'invalid_window'
  | 'window_order'
  | 'window_too_large'
  | 'internal_error'
  | TvMetadataError['reason']
  | MovieMetadataError['reason']
  | MusicMetadataError['reason']
  | BooksMetadataError['reason'];

function toolError(error: ToolErrorCode): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ error }) }],
    isError: true,
  };
}

function toolResult(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

/**
 * Map a metadata provider failure to its static reason code; anything else
 * escapes to the tool guard (log + internal_error). The four module error
 * classes carry the same `reason` shape, one instanceof chain covers them.
 */
function metadataToolError(error: unknown): ToolErrorCode | null {
  if (
    error instanceof TvMetadataError ||
    error instanceof MovieMetadataError ||
    error instanceof MusicMetadataError ||
    error instanceof BooksMetadataError
  ) {
    return error.reason;
  }
  return null;
}

/**
 * Run one provider search: validate the hits against the shared hit DTO,
 * answer provider failures with their reason code, let anything else
 * escape. The call is deferred so the provider-null checks stay at the
 * call sites, where the degradation is visible.
 */
async function providerSearch<T>(
  call: () => Promise<T[]>,
  hitSchema: z.ZodType<T>,
): Promise<CallToolResult> {
  try {
    return toolResult(z.array(hitSchema).parse(await call()));
  } catch (error) {
    const reason = metadataToolError(error);
    if (reason !== null) {
      return toolError(reason);
    }
    throw error;
  }
}

// The tracked modules — the same ids the registry mounts and the indexer
// category map keys on (INDEXER_MEDIA_TYPE_CATEGORIES).
const MODULE_SCHEMA = z.enum(['tv', 'movies', 'music', 'books']);
const LIBRARY_ID_SCHEMA = z.string().uuid();
// Matches the REST metadata-search bounds (issues #34/#39/#43).
const METADATA_QUERY_SCHEMA = z.string().trim().min(1).max(100);
// Matches the shared INDEXER_SEARCH_REQUEST bounds (issue #78).
const RELEASE_QUERY_SCHEMA = z.string().trim().min(1).max(200);
const RELEASE_LIMIT_SCHEMA = z.coerce.number().int().positive().max(100);

// A tool answer lands in the agent's context whole, so every episode list is
// paged: a library with a large backlog has thousands of missing episodes.
const EPISODE_PAGE_SHAPE = {
  limit: z.coerce.number().int().positive().max(500).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
};

const SEARCH_LIBRARY_INPUT = z.object({
  query: RELEASE_QUERY_SCHEMA,
  module: MODULE_SCHEMA.optional(),
  limit: RELEASE_LIMIT_SCHEMA.optional(),
});
const GET_ITEM_INPUT = z.object({
  module: MODULE_SCHEMA,
  id: LIBRARY_ID_SCHEMA,
});
const GET_CALENDAR_INPUT = z.object({
  start: z.string().optional(),
  end: z.string().optional(),
  ...EPISODE_PAGE_SHAPE,
});
const GET_MISSING_INPUT = z.object(EPISODE_PAGE_SHAPE);
const SEARCH_METADATA_INPUT = z.object({
  module: MODULE_SCHEMA,
  query: METADATA_QUERY_SCHEMA,
});
const SEARCH_RELEASES_INPUT = z.object({
  query: RELEASE_QUERY_SCHEMA,
  module: MODULE_SCHEMA,
  limit: RELEASE_LIMIT_SCHEMA.optional(),
});

/** Default search_library cap per entity type; the REST grids paginate none. */
const SEARCH_LIMIT_DEFAULT = 25;
/** Default get_calendar / get_missing page size. */
const EPISODE_LIMIT_DEFAULT = 100;
/** Default search_releases cap over the merged fan-out. */
const RELEASE_LIMIT_DEFAULT = 50;
const MS_PER_DAY = 86_400_000;
/** A missing calendar end defaults to 30 days past the start — Sonarr-like. */
const CALENDAR_DEFAULT_WINDOW_DAYS = 30;

/** One page of a full list, with the facts an agent needs to ask for the rest. */
function page<T>(
  items: readonly T[],
  input: { limit?: number; offset?: number },
): { items: T[]; total: number; truncated: boolean } {
  const offset = input.offset ?? 0;
  const end = offset + (input.limit ?? EPISODE_LIMIT_DEFAULT);
  return { items: items.slice(offset, end), total: items.length, truncated: items.length > end };
}

/**
 * Best availability first: seeded torrents by seeder count, then releases
 * without a swarm (usenet, feeds that report none), then dead torrents. The
 * fan-out merges in indexer order, so capping it unsorted would show the
 * first indexer's releases and drop everyone else's.
 */
function byAvailability(a: IndexerRelease, b: IndexerRelease): number {
  const score = (release: IndexerRelease): number => release.seeders ?? 0.5;
  return score(b) - score(a);
}

export function createMcpTools(deps: McpToolDeps): McpToolDefinition[] {
  const definitions: McpToolDefinition[] = [
    {
      name: 'search_library',
      description:
        'Text search across the tracked libraries — TV series, movies, music artists and albums, ' +
        'book authors and books. Each hit carries the library id that get_item consumes; pass module ' +
        'to narrow to one media type. Every entity type contributes at most limit hits (default 25), ' +
        'best title matches first; truncated is true when more matched.',
      inputSchema: SEARCH_LIBRARY_INPUT.shape,
      run: async (args) => {
        const input = SEARCH_LIBRARY_INPUT.parse(args);
        const response = await deps.librarySearch.search({
          query: input.query,
          module: input.module,
          limit: input.limit ?? SEARCH_LIMIT_DEFAULT,
        });
        return toolResult(LIBRARY_SEARCH_RESPONSE.parse(response));
      },
    },
    {
      name: 'get_item',
      description:
        'Full detail for one tracked entity by module and library id, as search_library returns them. ' +
        'Music and books resolve artist/author and album/book alike from the same id; answers ' +
        'not_found when no tracked entity has the id.',
      inputSchema: GET_ITEM_INPUT.shape,
      run: async (args) => {
        const input = GET_ITEM_INPUT.parse(args);
        const now = new Date();
        switch (input.module) {
          case 'tv': {
            const detail = await deps.tvSeriesStore.getSeriesDetail(input.id, now);
            if (detail === null) {
              return toolError('not_found');
            }
            return toolResult(TV_SERIES_DETAIL_DTO.parse(toSeriesDetailDto(detail)));
          }
          case 'movies': {
            const movie = await deps.movieLibraryStore.getMovie(input.id);
            if (movie === null) {
              return toolError('not_found');
            }
            return toolResult(MOVIE_LIBRARY_DETAIL_DTO.parse(toMovieDetailDto(movie)));
          }
          case 'music': {
            // Parent-first: an artist id and an album id are both uuids, so
            // the lookup order is the only disambiguation — at most one
            // extra indexed point query on a miss.
            const artist = await deps.musicLibraryStore.getArtistWithAlbums(input.id);
            if (artist !== null) {
              return toolResult(
                MUSIC_LIBRARY_DETAIL_DTO.parse({
                  artist: toMusicArtistDto(artist.artist),
                  albums: artist.albums.map(toMusicAlbumDto),
                }),
              );
            }
            const album = await deps.musicLibraryStore.getAlbumWithTracks(input.id);
            if (album === null) {
              return toolError('not_found');
            }
            return toolResult(
              MUSIC_ALBUM_DETAIL_DTO.parse({
                album: toMusicAlbumDto(album.album),
                tracks: album.tracks.map(toMusicTrackDto),
              }),
            );
          }
          case 'books': {
            const author = await deps.booksLibraryStore.getAuthorWithBooks(input.id);
            if (author !== null) {
              return toolResult(BOOK_LIBRARY_DETAIL_DTO.parse(author));
            }
            const book = await deps.booksLibraryStore.getBookWithEditions(input.id);
            if (book === null) {
              return toolError('not_found');
            }
            return toolResult(BOOK_BOOK_DETAIL_DTO.parse(book));
          }
        }
      },
    },
    {
      name: 'get_calendar',
      description:
        'TV episodes airing inside a date window over the tracked library. Bounds accept YYYY-MM-DD ' +
        'or full ISO-8601 timestamps and are read as UTC. A missing start defaults to yesterday in UTC, ' +
        'so the current day is covered in every timezone; a missing end defaults to 30 days after the ' +
        'start (or after today when the start is missing too). Windows are capped at 366 days. Answers ' +
        'at most limit episodes (default 100) by air date; when truncated is true, pass offset for more.',
      inputSchema: GET_CALENDAR_INPUT.shape,
      run: async (args) => {
        const input = GET_CALENDAR_INPUT.parse(args);
        const startProvided = input.start !== undefined && input.start.trim() !== '';
        const endProvided = input.end !== undefined && input.end.trim() !== '';
        // An unparseable provided start falls back to "now" for the default
        // end; parseCalendarWindow answers invalid_window for it below.
        const base = startProvided ? new Date(input.start?.trim() ?? '') : new Date();
        const baseTime = Number.isNaN(base.getTime()) ? Date.now() : base.getTime();
        const parsed = parseCalendarWindow({
          // Air dates are stored as midnight UTC of the calendar day. In the
          // evening west of UTC the UTC date is already tomorrow, so
          // starting at it would leave out tonight's episodes.
          start: startProvided
            ? input.start?.trim()
            : new Date(baseTime - MS_PER_DAY).toISOString().slice(0, 10),
          end: endProvided
            ? input.end?.trim()
            : new Date(baseTime + CALENDAR_DEFAULT_WINDOW_DAYS * MS_PER_DAY)
                .toISOString()
                .slice(0, 10),
        });
        if (!parsed.ok) {
          return toolError(parsed.error);
        }
        const episodes = await deps.tvCalendarStore.listEpisodesInWindow(parsed.start, parsed.end);
        const { items, total, truncated } = page(episodes, input);
        return toolResult(
          MCP_CALENDAR_RESPONSE.parse({
            start: parsed.startEcho,
            end: parsed.endEcho,
            episodes: items.map(toCalendarEpisodeDto),
            total,
            truncated,
          }),
        );
      },
    },
    {
      name: 'get_missing',
      description:
        'The tracked TV episodes that are monitored, past their air date, and still missing a file, ' +
        'oldest first. Specials (season 0) are left out. Answers at most limit episodes (default 100); ' +
        'total counts them all, and when truncated is true, pass offset for more.',
      inputSchema: GET_MISSING_INPUT.shape,
      run: async (args) => {
        const input = GET_MISSING_INPUT.parse(args);
        const episodes = await deps.tvCalendarStore.listMissingEpisodes(new Date());
        const { items, total, truncated } = page(episodes, input);
        return toolResult(
          MCP_MISSING_RESPONSE.parse({
            episodes: items.map(toCalendarEpisodeDto),
            total,
            truncated,
          }),
        );
      },
    },
    {
      name: 'search_metadata',
      description:
        'Search the metadata provider of a module: TMDB for TV series and movies (answers ' +
        'provider_not_configured until the server has a TMDB API key), MusicBrainz for music ' +
        'artists, OpenLibrary for books.',
      inputSchema: SEARCH_METADATA_INPUT.shape,
      run: async (args) => {
        const input = SEARCH_METADATA_INPUT.parse(args);
        switch (input.module) {
          case 'tv': {
            const provider = deps.tvMetadataProvider;
            if (provider === null) {
              return toolError('provider_not_configured');
            }
            return providerSearch(() => provider.searchSeries(input.query), TV_METADATA_SEARCH_HIT);
          }
          case 'movies': {
            const provider = deps.movieMetadataProvider;
            if (provider === null) {
              return toolError('provider_not_configured');
            }
            return providerSearch(() => provider.searchMovies(input.query), MOVIE_METADATA_SEARCH_HIT);
          }
          case 'music': {
            const provider = deps.musicMetadataProvider;
            return providerSearch(() => provider.searchArtists(input.query), MUSIC_METADATA_SEARCH_HIT);
          }
          case 'books': {
            const provider = deps.booksMetadataProvider;
            return providerSearch(() => provider.searchBooks(input.query), BOOK_METADATA_SEARCH_HIT);
          }
        }
      },
    },
    {
      name: 'search_releases',
      description:
        'Search the configured indexers for releases of a media module — the same fan-out the ' +
        'module release-search routes use. Answers at most limit releases (default 50), best seeded ' +
        'first; total counts them all. Download links are left out because they can carry indexer ' +
        'credentials. Answers indexer_search_unavailable when the server has no indexer search wired.',
      inputSchema: SEARCH_RELEASES_INPUT.shape,
      run: async (args) => {
        const input = SEARCH_RELEASES_INPUT.parse(args);
        const indexerSearch = deps.indexerSearch;
        if (!indexerSearch) {
          return toolError('indexer_search_unavailable');
        }
        const response = await indexerSearch.search({
          query: input.query,
          mediaType: input.module,
        });
        const { items, total, truncated } = page([...response.results].sort(byAvailability), {
          limit: input.limit ?? RELEASE_LIMIT_DEFAULT,
        });
        // The parse is what drops downloadUrl and guid (see MCP_RELEASE).
        return toolResult(
          MCP_RELEASE_SEARCH_RESPONSE.parse({
            results: items,
            errors: response.errors,
            total,
            truncated,
          }),
        );
      },
    },
  ];

  // The guard: the SDK would surface a thrown error's message to the agent
  // verbatim, so anything that escapes a tool's known-error mapping becomes
  // a static internal_error here, logged server-side instead.
  return definitions.map((tool) => ({
    ...tool,
    run: async (args: Record<string, unknown>): Promise<CallToolResult> => {
      try {
        return await tool.run(args);
      } catch (error) {
        deps.logger.error({ err: error }, `MCP tool ${tool.name} failed`);
        return toolError('internal_error');
      }
    },
  }));
}