/**
 * Tool-layer tests for the MCP read tools (issue #217, M16 slice C): the
 * per-tool behaviour against fake stores/providers — the same fake-seam
 * discipline the module router tests use — plus the error paths and the
 * internal-failure guard. The registration shape over the real SDK
 * (names, converted JSON schemas, annotations) is asserted in
 * routes.test.ts, where the transport runs.
 */
import { describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BooksMetadataError } from '@mediarr/module-books';
import { MovieMetadataError } from '@mediarr/module-movies';
import { MusicMetadataError } from '@mediarr/module-music';
import {
  TvMetadataError,
  type TvCalendarEpisodeRow,
  type TvSeriesDetailRow,
} from '@mediarr/module-tv';
import type {
  MusicAlbumLibraryRow,
  MusicAlbumTrackRow,
  MusicArtistLibraryRow,
} from '@mediarr/module-music';
import type { MovieDetailRow } from '@mediarr/module-movies';
import type { Logger } from '../lib/logger.js';
import { createMcpTools, type McpToolDefinition, type McpToolDeps } from './tools.js';

// RFC-4122 v4-shaped ids: z.string().uuid() guards every library id the
// tools accept, and the fixtures stay readable.
const SERIES_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const MOVIE_ID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const ARTIST_ID = 'c3d4e5f6-a7b8-4c9d-8e1f-2a3b4c5d6e7f';
const ALBUM_ID = 'd4e5f6a7-b8c9-4d0e-9f2a-3b4c5d6e7f80';
const TRACK_ID = 'e5f6a7b8-c9d0-4e1f-8a3b-4c5d6e7f8091';
const AUTHOR_ID = 'f6a7b8c9-d0e1-4f2a-9b4c-5d6e7f8091a2';
const BOOK_ID = 'a7b8c9d0-e1f2-4a3b-8c5d-6e7f8091a2b3';
const EDITION_ID = 'b8c9d0e1-f2a3-4b4c-9d6e-7f8091a2b3c4';
const EPISODE_ID = 'c9d0e1f2-a3b4-4c5d-8e7f-8091a2b3c4d5';

const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');
const CREATED_AT_ISO = '2026-01-01T00:00:00.000Z';

function seriesDetail(): TvSeriesDetailRow {
  return {
    series: {
      id: SERIES_ID,
      title: 'Severance',
      tmdbId: 95557,
      monitored: true,
      qualityProfileId: null,
      qualityProfileName: null,
      overview: null,
      posterUrl: null,
      status: 'Returning Series',
      network: null,
      firstAiredAt: null,
      path: null,
    },
    stats: { total: 0, aired: 0, withFile: 0 },
    bestQuality: null,
    episodes: [],
  };
}

function movieDetail(): MovieDetailRow {
  return {
    id: MOVIE_ID,
    tmdbId: 27205,
    title: 'Inception',
    sortTitle: null,
    overview: null,
    posterUrl: null,
    year: 2010,
    monitored: true,
    path: null,
    qualityProfileId: null,
    mediaItemId: null,
    filePath: null,
    quality: null,
    createdAt: CREATED_AT,
    qualityProfileName: null,
    collectionName: null,
  };
}

function artistRow(): MusicArtistLibraryRow {
  return {
    id: ARTIST_ID,
    artistMbid: 'b10bbbfc-cf9e-42d4-a682-388eaa2304e4',
    name: 'Radiohead',
    sortName: null,
    monitored: true,
    path: null,
    qualityProfileId: null,
    mediaItemId: null,
    mediaItemThumbKey: null,
    createdAt: CREATED_AT,
  };
}

function albumRow(): MusicAlbumLibraryRow {
  return {
    id: ALBUM_ID,
    artistId: ARTIST_ID,
    title: 'OK Computer',
    releaseMbid: null,
    releaseGroupId: null,
    year: 1997,
    monitored: true,
    mediaItemId: null,
    mediaItemThumbKey: null,
    quality: null,
    createdAt: CREATED_AT,
  };
}

function trackRow(): MusicAlbumTrackRow {
  return {
    id: TRACK_ID,
    albumId: ALBUM_ID,
    discNumber: 1,
    trackNumber: 1,
    title: 'Airbag',
    durationMs: 282_000,
    isrc: null,
    mediaItemId: null,
    filePath: null,
    quality: null,
  };
}

function calendarEpisode(
  overrides: Partial<TvCalendarEpisodeRow> = {},
): TvCalendarEpisodeRow {
  return {
    episodeId: EPISODE_ID,
    seriesId: SERIES_ID,
    seriesTitle: 'Severance',
    seasonNumber: 1,
    episodeNumber: '4',
    title: null,
    airDate: new Date('2026-12-15T00:00:00.000Z'),
    stillUrl: null,
    monitored: true,
    mediaItemId: null,
    filePath: null,
    quality: null,
    ...overrides,
  };
}

// Books library reads return DTO-shaped results (the store's naming note),
// so the book fakes are plain DTO objects.
const bookAuthor = {
  id: AUTHOR_ID,
  authorKey: 'OL1A',
  name: 'Ursula K. Le Guin',
  sortName: null,
  monitored: true,
  path: null,
  qualityProfileId: null,
  createdAt: CREATED_AT_ISO,
};
const book = {
  id: BOOK_ID,
  authorId: AUTHOR_ID,
  title: 'A Wizard of Earthsea',
  workKey: 'OL1W',
  year: 1968,
  monitored: true,
  createdAt: CREATED_AT_ISO,
};
const bookEdition = {
  id: EDITION_ID,
  bookId: BOOK_ID,
  editionKey: 'OL1M',
  isbn10: null,
  isbn13: '9780553262551',
  format: 'epub',
  mediaItemId: null,
  filePath: null,
  quality: null,
};

const libraryHit = {
  module: 'tv' as const,
  type: 'series' as const,
  id: SERIES_ID,
  title: 'Severance',
  context: null,
  year: null,
  monitored: true,
};
const tvHit = {
  tmdbId: 95557,
  title: 'Severance',
  overview: null,
  posterUrl: null,
  firstAiredAt: null,
};
const movieHit = {
  tmdbId: 27205,
  title: 'Inception',
  overview: null,
  posterUrl: null,
  releaseDate: null,
};
const musicHit = {
  artistMbid: 'b10bbbfc-cf9e-42d4-a682-388eaa2304e4',
  name: 'Radiohead',
  disambiguation: null,
  score: 100,
};
const bookHit = {
  workKey: 'OL1W',
  editionKey: null,
  title: 'A Wizard of Earthsea',
  authorNames: ['Ursula K. Le Guin'],
  firstPublishYear: 1968,
  coverImageUrl: null,
};
const indexerRelease = {
  title: 'Severance S01E04 1080p',
  size: 1_234_567,
  seeders: 4,
  leechers: 0,
  downloadUrl: 'magnet:xt=urn:btih:abc',
  guid: 'abc',
  category: 5040,
};

/** Neutral stubs: transport-level tests never drive a tool, and the
 * behaviour tests override exactly what they assert on. */
function stubDeps(overrides: Partial<McpToolDeps> = {}): McpToolDeps {
  return {
    librarySearch: { search: async () => ({ results: [], truncated: false }) },
    tvSeriesStore: { getSeriesDetail: async () => null },
    tvCalendarStore: {
      listEpisodesInWindow: async () => [],
      listMissingEpisodes: async () => [],
    },
    movieLibraryStore: { getMovie: async () => null },
    musicLibraryStore: {
      getArtistWithAlbums: async () => null,
      getAlbumWithTracks: async () => null,
    },
    booksLibraryStore: {
      getAuthorWithBooks: async () => null,
      getBookWithEditions: async () => null },
    tvMetadataProvider: null,
    movieMetadataProvider: null,
    musicMetadataProvider: {
      searchArtists: async () => [],
      getArtist: async () => null,
      getAlbum: async () => null,
      getRelease: async () => null,
    },
    booksMetadataProvider: {
      searchBooks: async () => [],
      getAuthor: async () => null,
      getWork: async () => null,
      getEdition: async () => null,
    },
    logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as Logger,
    ...overrides,
  };
}

function tool(deps: McpToolDeps, name: string): McpToolDefinition {
  const found = createMcpTools(deps).find((candidate) => candidate.name === name);
  if (found === undefined) {
    throw new Error(`tool ${name} is not registered`);
  }
  return found;
}

function payload(result: CallToolResult): unknown {
  const parts = Array.isArray(result.content) ? result.content : [];
  const text = parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('');
  return JSON.parse(text);
}

function expectToolError(result: CallToolResult, code: string): void {
  expect(result.isError).toBe(true);
  expect(payload(result)).toEqual({ error: code });
}

describe('MCP read tools (issue #217)', () => {
  describe('registration', () => {
    it('registers the six read tools in order, each with an agent-facing description', () => {
      const tools = createMcpTools(stubDeps());
      expect(tools.map((t) => t.name)).toEqual([
        'search_library',
        'get_item',
        'get_calendar',
        'get_missing',
        'search_metadata',
        'search_releases',
      ]);
      for (const definition of tools) {
        expect(definition.description.length).toBeGreaterThan(0);
      }
    });

    it('exposes the input shapes', () => {
      const tools = createMcpTools(stubDeps());
      const shapeOf = (name: string): string[] =>
        Object.keys(tools.find((t) => t.name === name)?.inputSchema ?? {});
      expect(shapeOf('search_library')).toEqual(['query', 'module', 'limit']);
      expect(shapeOf('get_item')).toEqual(['module', 'id']);
      expect(shapeOf('get_calendar')).toEqual(['start', 'end', 'limit', 'offset']);
      expect(shapeOf('get_missing')).toEqual(['limit', 'offset']);
      expect(shapeOf('search_metadata')).toEqual(['module', 'query']);
      expect(shapeOf('search_releases')).toEqual(['query', 'module', 'limit']);
    });
  });

  describe('search_library', () => {
    it('passes the query, module filter and limit to the library search', async () => {
      const search = vi.fn(async () => ({ results: [libraryHit], truncated: true }));
      const deps = stubDeps({ librarySearch: { search } });

      const result = await tool(deps, 'search_library').run({
        query: 'severance',
        module: 'tv',
        limit: 5,
      });

      expect(search).toHaveBeenCalledWith({ query: 'severance', module: 'tv', limit: 5 });
      expect(result.isError).toBeUndefined();
      expect(payload(result)).toEqual({ results: [libraryHit], truncated: true });
    });

    it('defaults the per-entity-type limit to 25', async () => {
      const search = vi.fn(async () => ({ results: [], truncated: false }));
      const deps = stubDeps({ librarySearch: { search } });

      await tool(deps, 'search_library').run({ query: 'severance' });

      expect(search).toHaveBeenCalledWith({ query: 'severance', module: undefined, limit: 25 });
    });
  });

  describe('get_item', () => {
    it('returns the series detail for tv ids', async () => {
      const getSeriesDetail = vi.fn(async () => seriesDetail());
      const deps = stubDeps({ tvSeriesStore: { getSeriesDetail } });

      const result = await tool(deps, 'get_item').run({ module: 'tv', id: SERIES_ID });

      expect(getSeriesDetail).toHaveBeenCalledWith(SERIES_ID, expect.any(Date));
      expect(result.isError).toBeUndefined();
      expect(payload(result)).toMatchObject({
        id: SERIES_ID,
        title: 'Severance',
        stats: { total: 0, aired: 0, withFile: 0 },
        seasons: [],
      });
    });

    it('returns the movie detail for movies ids', async () => {
      const getMovie = vi.fn(async () => movieDetail());
      const deps = stubDeps({ movieLibraryStore: { getMovie } });

      const result = await tool(deps, 'get_item').run({ module: 'movies', id: MOVIE_ID });

      expect(getMovie).toHaveBeenCalledWith(MOVIE_ID);
      expect(payload(result)).toMatchObject({ id: MOVIE_ID, title: 'Inception', year: 2010 });
    });

    it('resolves music ids artist-first and stops at the artist hit', async () => {
      const getArtistWithAlbums = vi.fn(async () => ({
        artist: artistRow(),
        albums: [albumRow()],
      }));
      const getAlbumWithTracks = vi.fn(async () => null);
      const deps = stubDeps({
        musicLibraryStore: { getArtistWithAlbums, getAlbumWithTracks },
      });

      const result = await tool(deps, 'get_item').run({ module: 'music', id: ARTIST_ID });

      expect(getArtistWithAlbums).toHaveBeenCalledWith(ARTIST_ID);
      expect(getAlbumWithTracks).not.toHaveBeenCalled();
      expect(payload(result)).toMatchObject({
        artist: { id: ARTIST_ID, name: 'Radiohead' },
        albums: [{ id: ALBUM_ID, title: 'OK Computer' }],
      });
    });

    it('falls back to the album detail, in artist-first order', async () => {
      const getArtistWithAlbums = vi.fn(async () => null);
      const getAlbumWithTracks = vi.fn(async () => ({
        album: albumRow(),
        tracks: [trackRow()],
      }));
      const deps = stubDeps({
        musicLibraryStore: { getArtistWithAlbums, getAlbumWithTracks },
      });

      const result = await tool(deps, 'get_item').run({ module: 'music', id: ALBUM_ID });

      expect(getArtistWithAlbums).toHaveBeenCalledWith(ALBUM_ID);
      expect(getAlbumWithTracks).toHaveBeenCalledWith(ALBUM_ID);
      expect(getArtistWithAlbums.mock.invocationCallOrder[0]).toBeLessThan(
        getAlbumWithTracks.mock.invocationCallOrder[0] as number,
      );
      expect(payload(result)).toMatchObject({
        album: { id: ALBUM_ID },
        tracks: [{ id: TRACK_ID, title: 'Airbag' }],
      });
    });

    it('answers not_found when no music entity has the id', async () => {
      const deps = stubDeps();
      const result = await tool(deps, 'get_item').run({ module: 'music', id: ARTIST_ID });
      expectToolError(result, 'not_found');
    });

    it('resolves books ids author-first, falling back to the book detail', async () => {
      const getAuthorWithBooks = vi.fn(
        // Null-capable so the second call can flip the fake to a miss.
        async (): Promise<{ author: typeof bookAuthor; books: typeof book[] } | null> => ({
          author: bookAuthor,
          books: [book],
        }),
      );
      const getBookWithEditions = vi.fn(async () => ({
        book,
        editions: [bookEdition],
      }));
      const deps = stubDeps({
        booksLibraryStore: { getAuthorWithBooks, getBookWithEditions },
      });

      const asAuthor = await tool(deps, 'get_item').run({ module: 'books', id: AUTHOR_ID });
      expect(getBookWithEditions).not.toHaveBeenCalled();
      expect(payload(asAuthor)).toMatchObject({
        author: { id: AUTHOR_ID, name: 'Ursula K. Le Guin' },
        books: [{ id: BOOK_ID }],
      });

      getAuthorWithBooks.mockResolvedValueOnce(null);
      const asBook = await tool(deps, 'get_item').run({ module: 'books', id: BOOK_ID });
      expect(getAuthorWithBooks).toHaveBeenLastCalledWith(BOOK_ID);
      expect(getBookWithEditions).toHaveBeenCalledWith(BOOK_ID);
      expect(payload(asBook)).toMatchObject({
        book: { id: BOOK_ID },
        editions: [{ id: EDITION_ID, isbn13: '9780553262551' }],
      });
    });

    it('answers not_found when no books entity has the id', async () => {
      const deps = stubDeps();
      const result = await tool(deps, 'get_item').run({ module: 'books', id: BOOK_ID });
      expectToolError(result, 'not_found');
    });
  });

  describe('get_calendar', () => {
    it('defaults a bare call to yesterday through 30 days out', async () => {
      const listEpisodesInWindow = vi.fn(async () => []);
      const deps = stubDeps({
        tvCalendarStore: { listEpisodesInWindow, listMissingEpisodes: async () => [] },
      });

      await tool(deps, 'get_calendar').run({});

      const todayMs = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
      // The default end is a date-only bound 30 days out, expanded to the
      // end of that UTC day by parseCalendarWindow.
      expect(listEpisodesInWindow).toHaveBeenCalledWith(
        new Date(todayMs - 86_400_000),
        new Date(todayMs + 30 * 86_400_000 + 86_399_999),
      );
    });

    it('covers tonight by default when the UTC date is already tomorrow', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T01:00:00.000Z') });
      try {
        const listEpisodesInWindow = vi.fn(async () => []);
        const deps = stubDeps({
          tvCalendarStore: { listEpisodesInWindow, listMissingEpisodes: async () => [] },
        });

        // 20:00 on 25 December in New York.
        await tool(deps, 'get_calendar').run({});

        expect(listEpisodesInWindow).toHaveBeenCalledWith(
          new Date('2026-12-25T00:00:00.000Z'),
          new Date('2027-01-25T23:59:59.999Z'),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('pages a crowded window', async () => {
      const rows = [1, 2, 3].map((n) => calendarEpisode({ episodeNumber: String(n) }));
      const deps = stubDeps({
        tvCalendarStore: {
          listEpisodesInWindow: async () => rows,
          listMissingEpisodes: async () => [],
        },
      });

      const result = await tool(deps, 'get_calendar').run({ limit: 1, offset: 1 });

      expect(payload(result)).toMatchObject({
        episodes: [{ episodeNumber: '2' }],
        total: 3,
        truncated: true,
      });
    });

    it('maps an explicit window through the shared calendar DTO', async () => {
      const listEpisodesInWindow = vi.fn(async () => [calendarEpisode()]);
      const deps = stubDeps({
        tvCalendarStore: { listEpisodesInWindow, listMissingEpisodes: async () => [] },
      });

      const result = await tool(deps, 'get_calendar').run({
        start: '2026-12-01',
        end: '2026-12-31',
      });

      expect(listEpisodesInWindow).toHaveBeenCalledWith(
        new Date('2026-12-01T00:00:00.000Z'),
        new Date('2026-12-31T23:59:59.999Z'),
      );
      expect(payload(result)).toEqual({
        start: '2026-12-01T00:00:00.000Z',
        end: '2026-12-31T23:59:59.999Z',
        episodes: [
          {
            episodeId: EPISODE_ID,
            seriesId: SERIES_ID,
            seriesTitle: 'Severance',
            seasonNumber: 1,
            episodeNumber: '4',
            title: null,
            airDate: '2026-12-15T00:00:00.000Z',
            stillUrl: null,
            monitored: true,
            hasFile: false,
            quality: null,
          },
        ],
        total: 1,
        truncated: false,
      });
    });

    it('answers the window reason codes as tool errors', async () => {
      const deps = stubDeps();
      const ordered = await tool(deps, 'get_calendar').run({
        start: '2026-12-02',
        end: '2026-12-01',
      });
      expectToolError(ordered, 'window_order');

      const invalid = await tool(deps, 'get_calendar').run({ start: 'not-a-date' });
      expectToolError(invalid, 'invalid_window');

      const tooLarge = await tool(deps, 'get_calendar').run({
        start: '2026-01-01',
        end: '2027-06-01',
      });
      expectToolError(tooLarge, 'window_too_large');
    });
  });

  describe('get_missing', () => {
    it('returns the missing view mapped through the shared DTO', async () => {
      const listMissingEpisodes = vi.fn(async () => [calendarEpisode()]);
      const deps = stubDeps({
        tvCalendarStore: { listEpisodesInWindow: async () => [], listMissingEpisodes },
      });

      const result = await tool(deps, 'get_missing').run({});

      expect(listMissingEpisodes).toHaveBeenCalledWith(expect.any(Date));
      expect(payload(result)).toEqual({
        episodes: [
          {
            episodeId: EPISODE_ID,
            seriesId: SERIES_ID,
            seriesTitle: 'Severance',
            seasonNumber: 1,
            episodeNumber: '4',
            title: null,
            airDate: '2026-12-15T00:00:00.000Z',
            stillUrl: null,
            monitored: true,
            hasFile: false,
            quality: null,
          },
        ],
        total: 1,
        truncated: false,
      });
    });

    it('caps a large backlog at 100 episodes and pages through the rest', async () => {
      const rows = Array.from({ length: 120 }, (_, index) =>
        calendarEpisode({ episodeNumber: String(index + 1) }),
      );
      const deps = stubDeps({
        tvCalendarStore: {
          listEpisodesInWindow: async () => [],
          listMissingEpisodes: async () => rows,
        },
      });
      const numbers = (result: CallToolResult): string[] =>
        (payload(result) as { episodes: { episodeNumber: string }[] }).episodes.map(
          (episode) => episode.episodeNumber,
        );

      const first = await tool(deps, 'get_missing').run({});
      expect(payload(first)).toMatchObject({ total: 120, truncated: true });
      expect(numbers(first)).toHaveLength(100);

      const rest = await tool(deps, 'get_missing').run({ offset: 100 });
      expect(payload(rest)).toMatchObject({ total: 120, truncated: false });
      expect(numbers(rest)).toHaveLength(20);
      expect(numbers(rest)[0]).toBe('101');
    });
  });

  describe('search_metadata', () => {
    it('routes tv search to the TMDB provider', async () => {
      const searchSeries = vi.fn(async () => [tvHit]);
      const deps = stubDeps({
        tvMetadataProvider: {
          searchSeries,
          getSeries: async () => null,
          getSeasonEpisodes: async () => [],
        },
      });

      const result = await tool(deps, 'search_metadata').run({
        module: 'tv',
        query: 'severance',
      });

      expect(searchSeries).toHaveBeenCalledWith('severance');
      expect(payload(result)).toEqual([tvHit]);
    });

    it('routes movies search to the movie TMDB provider', async () => {
      const searchMovies = vi.fn(async () => [movieHit]);
      const deps = stubDeps({
        movieMetadataProvider: { searchMovies, getMovie: async () => null },
      });

      const result = await tool(deps, 'search_metadata').run({
        module: 'movies',
        query: 'inception',
      });

      expect(searchMovies).toHaveBeenCalledWith('inception');
      expect(payload(result)).toEqual([movieHit]);
    });

    it('answers provider_not_configured for tv and movies without a TMDB key', async () => {
      const deps = stubDeps();
      const tv = await tool(deps, 'search_metadata').run({ module: 'tv', query: 'x' });
      expectToolError(tv, 'provider_not_configured');
      const movies = await tool(deps, 'search_metadata').run({ module: 'movies', query: 'x' });
      expectToolError(movies, 'provider_not_configured');
    });

    it('searches MusicBrainz and OpenLibrary, which need no configuration', async () => {
      const searchArtists = vi.fn(async () => [musicHit]);
      const searchBooks = vi.fn(async () => [bookHit]);
      const deps = stubDeps({
        musicMetadataProvider: {
          searchArtists,
          getArtist: async () => null,
          getAlbum: async () => null,
          getRelease: async () => null,
        },
        booksMetadataProvider: {
          searchBooks,
          getAuthor: async () => null,
          getWork: async () => null,
          getEdition: async () => null,
        },
      });

      const music = await tool(deps, 'search_metadata').run({
        module: 'music',
        query: 'radiohead',
      });
      expect(searchArtists).toHaveBeenCalledWith('radiohead');
      expect(payload(music)).toEqual([musicHit]);

      const books = await tool(deps, 'search_metadata').run({
        module: 'books',
        query: 'earthsea',
      });
      expect(searchBooks).toHaveBeenCalledWith('earthsea');
      expect(payload(books)).toEqual([bookHit]);
    });

    it('maps provider failures to their static reason codes', async () => {
      const failing = (error: Error) => async () => {
        throw error;
      };
      const deps = stubDeps({
        tvMetadataProvider: {
          searchSeries: failing(new TvMetadataError('rate_limited')),
          getSeries: async () => null,
          getSeasonEpisodes: async () => [],
        },
        movieMetadataProvider: {
          searchMovies: failing(new MovieMetadataError('unauthorized')),
          getMovie: async () => null,
        },
        musicMetadataProvider: {
          searchArtists: failing(new MusicMetadataError('upstream')),
          getArtist: async () => null,
          getAlbum: async () => null,
          getRelease: async () => null,
        },
        booksMetadataProvider: {
          searchBooks: failing(new BooksMetadataError('timeout')),
          getAuthor: async () => null,
          getWork: async () => null,
          getEdition: async () => null,
        },
      });

      const tv = await tool(deps, 'search_metadata').run({ module: 'tv', query: 'x' });
      expectToolError(tv, 'rate_limited');
      const movies = await tool(deps, 'search_metadata').run({ module: 'movies', query: 'x' });
      expectToolError(movies, 'unauthorized');
      const music = await tool(deps, 'search_metadata').run({ module: 'music', query: 'x' });
      expectToolError(music, 'upstream');
      const books = await tool(deps, 'search_metadata').run({ module: 'books', query: 'x' });
      expectToolError(books, 'timeout');
    });
  });

  describe('search_releases', () => {
    it('delegates to the indexer fan-out with the module as mediaType', async () => {
      const search = vi.fn(async () => ({
        results: [indexerRelease],
        errors: [{ indexerId: 'idx-1', code: 'timeout' }],
      }));
      const deps = stubDeps({ indexerSearch: { search } });

      const result = await tool(deps, 'search_releases').run({
        query: 'severance',
        module: 'tv',
      });

      expect(search).toHaveBeenCalledWith({ query: 'severance', mediaType: 'tv' });
      expect(payload(result)).toEqual({
        results: [
          {
            title: 'Severance S01E04 1080p',
            size: 1_234_567,
            seeders: 4,
            leechers: 0,
            category: 5040,
          },
        ],
        errors: [{ indexerId: 'idx-1', code: 'timeout' }],
        total: 1,
        truncated: false,
      });
    });

    it('never shows credentials carried by download links or guids', async () => {
      const deps = stubDeps({
        indexerSearch: {
          search: async () => ({
            results: [
              {
                ...indexerRelease,
                downloadUrl: 'https://indexer.example/api?t=get&id=1&apikey=fixture-secret',
                guid: 'https://indexer.example/dl/1?passkey=fixture-secret',
              },
            ],
            errors: [],
          }),
        },
      });

      const result = await tool(deps, 'search_releases').run({ query: 'x', module: 'tv' });

      expect(result.isError).toBeUndefined();
      expect(JSON.stringify(result)).not.toContain('fixture-secret');
    });

    it('caps across all indexers, best seeded first and dead torrents last', async () => {
      const release = (title: string, seeders: number | null) => ({
        ...indexerRelease,
        title,
        seeders,
      });
      const deps = stubDeps({
        indexerSearch: {
          search: async () => ({
            results: [
              release('dead', 0),
              release('weak', 1),
              release('usenet', null),
              release('strong', 90),
            ],
            errors: [],
          }),
        },
      });
      const titles = async (args: Record<string, unknown>) => {
        const result = payload(
          await tool(deps, 'search_releases').run({ query: 'x', module: 'tv', ...args }),
        ) as { results: { title: string }[]; total: number; truncated: boolean };
        return { ...result, results: result.results.map((entry) => entry.title) };
      };

      expect(await titles({})).toMatchObject({
        results: ['strong', 'weak', 'usenet', 'dead'],
        truncated: false,
      });
      expect(await titles({ limit: 2 })).toMatchObject({
        results: ['strong', 'weak'],
        total: 4,
        truncated: true,
      });
    });

    it('answers indexer_search_unavailable when no fan-out is wired', async () => {
      const deps = stubDeps();
      const result = await tool(deps, 'search_releases').run({
        query: 'severance',
        module: 'tv',
      });
      expectToolError(result, 'indexer_search_unavailable');
    });
  });

  describe('failure guard', () => {
    it('answers internal_error and logs when a store failure escapes', async () => {
      const errorSpy = vi.fn();
      const deps = stubDeps({
        logger: { error: errorSpy } as unknown as Logger,
        tvSeriesStore: {
          getSeriesDetail: async () => {
            throw new Error('db down');
          },
        },
      });

      const result = await tool(deps, 'get_item').run({ module: 'tv', id: SERIES_ID });

      expectToolError(result, 'internal_error');
      expect(errorSpy).toHaveBeenCalledOnce();
    });

    it('answers internal_error for args that fail the schema re-parse', async () => {
      const errorSpy = vi.fn();
      const deps = stubDeps({ logger: { error: errorSpy } as unknown as Logger });

      const result = await tool(deps, 'get_item').run({ module: 'tv', id: 'not-a-uuid' });

      expectToolError(result, 'internal_error');
      expect(errorSpy).toHaveBeenCalledOnce();
    });
  });
});