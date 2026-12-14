import { describe, expect, it } from 'vitest';
import {
  toCollectionMemberDto,
  toMovieCollectionDto,
  toMovieDetailDto,
  toMovieDto,
  toMovieGridItemDto,
  type MovieCollectionMemberRow,
  type MovieCollectionRowWithMovies,
  type MovieLibraryRow,
} from './store.js';

function row(overrides: Partial<MovieLibraryRow> = {}): MovieLibraryRow {
  return {
    id: 'movie-1',
    tmdbId: 603,
    title: 'The Matrix',
    sortTitle: null,
    overview: null,
    posterUrl: null,
    year: 1999,
    monitored: true,
    path: null,
    qualityProfileId: null,
    mediaItemId: 'mi-1',
    filePath: '/movies/The Matrix (1999)/The Matrix (1999).mkv',
    quality: null,
    createdAt: new Date('2026-12-13T00:00:00.000Z'),
    ...overrides,
  };
}

function member(overrides: Partial<MovieCollectionMemberRow> = {}): MovieCollectionMemberRow {
  return {
    id: 'movie-2',
    tmdbId: 348,
    title: 'Alien',
    year: 1979,
    posterUrl: null,
    monitored: true,
    filePath: null,
    ...overrides,
  };
}

describe('toMovieDto — quality slot (issue #36)', () => {
  it('passes a graded quality through for the UI badges', () => {
    const dto = toMovieDto(
      row({ quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' } }),
    );
    expect(dto.quality).toEqual({ resolution: '1080p', source: 'web', gradedFrom: 'filename' });
  });

  it('reports ungraded movies as null quality', () => {
    expect(toMovieDto(row()).quality).toBeNull();
  });

  // The jsonb slot predates the MOVIE_FILE_QUALITY contract and can hold
  // anything; a shape that doesn't validate is ungraded, never guessed —
  // the same rule the TV calendar serializer pins (#112).
  it('reports malformed or incomplete jsonb as null instead of guessing', () => {
    const cases: Array<[string, unknown]> = [
      ['missing gradedFrom', { resolution: '1080p', source: 'web' }],
      ['unknown resolution', { resolution: '4K', source: 'web', gradedFrom: 'filename' }],
      ['wrong gradedFrom', { resolution: '1080p', source: 'web', gradedFrom: 'probe' }],
      ['not an object', '1080p'],
      ['array', []],
    ];
    for (const [name, quality] of cases) {
      expect(toMovieDto(row({ quality })).quality, name).toBeNull();
    }
  });

  it('serializes createdAt as ISO-8601 and keeps the rest of the row intact', () => {
    expect(toMovieDto(row())).toEqual({
      id: 'movie-1',
      tmdbId: 603,
      title: 'The Matrix',
      sortTitle: null,
      overview: null,
      posterUrl: null,
      year: 1999,
      monitored: true,
      path: null,
      qualityProfileId: null,
      mediaItemId: 'mi-1',
      filePath: '/movies/The Matrix (1999)/The Matrix (1999).mkv',
      quality: null,
      createdAt: '2026-12-13T00:00:00.000Z',
    });
  });
});

describe('toMovieCollectionDto', () => {
  it('keeps the summary fields and maps every member through', () => {
    const collection: MovieCollectionRowWithMovies = {
      id: 'col-1',
      tmdbId: 2344,
      name: 'Matrix Collection',
      monitored: false,
      movies: [
        member(),
        member({ id: 'movie-3', title: 'The Matrix Reloaded', year: 2003, filePath: '/m/r.mkv' }),
      ],
    };
    expect(toMovieCollectionDto(collection)).toEqual({
      id: 'col-1',
      tmdbId: 2344,
      name: 'Matrix Collection',
      monitored: false,
      movies: [
        {
          id: 'movie-2',
          tmdbId: 348,
          title: 'Alien',
          year: 1979,
          posterUrl: null,
          monitored: true,
          filePath: null,
        },
        {
          id: 'movie-3',
          tmdbId: 348,
          title: 'The Matrix Reloaded',
          year: 2003,
          posterUrl: null,
          monitored: true,
          filePath: '/m/r.mkv',
        },
      ],
    });
    expect(toCollectionMemberDto(member({ posterUrl: 'https://img.example/p.jpg' })).posterUrl).toBe(
      'https://img.example/p.jpg',
    );
  });
});

describe('toMovieGridItemDto / toMovieDetailDto (issue #38)', () => {
  it('the grid item carries the display subset with the parsed quality', () => {
    const dto = toMovieGridItemDto({
      ...row(),
      qualityProfileName: 'Any',
      quality: { resolution: '1080p', source: 'bluray', gradedFrom: 'filename' },
    });
    expect(dto).toEqual({
      id: 'movie-1',
      title: 'The Matrix',
      tmdbId: 603,
      year: 1999,
      posterUrl: null,
      monitored: true,
      qualityProfileId: null,
      qualityProfileName: 'Any',
      filePath: '/movies/The Matrix (1999)/The Matrix (1999).mkv',
      quality: { resolution: '1080p', source: 'bluray', gradedFrom: 'filename' },
    });
  });

  it('the grid item reports malformed jsonb as ungraded, never guessed', () => {
    const dto = toMovieGridItemDto({
      ...row(),
      qualityProfileName: null,
      quality: { bogus: true },
    });
    expect(dto.quality).toBeNull();
  });

  it('the detail DTO is the full movie row plus the display joins', () => {
    const dto = toMovieDetailDto({
      ...row(),
      qualityProfileName: 'Any',
      collectionName: 'Matrix Collection',
    });
    expect(dto).toEqual({
      ...toMovieDto(row()),
      qualityProfileName: 'Any',
      collectionName: 'Matrix Collection',
    });
  });
});