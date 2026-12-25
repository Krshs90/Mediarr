import { describe, expect, it } from 'vitest';
import {
  BOOK_NAMING_DEFAULT_FORMAT,
  EPISODE_NAMING_DEFAULT_FORMAT,
  MOVIE_NAMING_DEFAULT_FORMAT,
  MUSIC_NAMING_DEFAULT_FORMAT,
} from '@mediarr/shared';
import { attributeTvFile } from './attribution.js';
import {
  effectiveFormat,
  extensionOf,
  joinPath,
  planTarget,
  renderBookTarget,
  renderMovieTarget,
  renderMusicTarget,
  renderTvTarget,
  sanitizePathSegment,
} from './layout.js';

describe('sanitizePathSegment', () => {
  it('replaces illegal characters, collapses runs, trims', () => {
    expect(sanitizePathSegment('AC/DC')).toBe('AC DC');
    expect(sanitizePathSegment('a:b*c?')).toBe('a b c');
    expect(sanitizePathSegment('  spaced   out  ')).toBe('spaced out');
    expect(sanitizePathSegment('quote"and<pipe>|')).toBe('quote and pipe');
  });
});

describe('joinPath / extensionOf', () => {
  it('joins without doubling slashes', () => {
    expect(joinPath('/library/', 'Show')).toBe('/library/Show');
    expect(joinPath('/library', 'Show')).toBe('/library/Show');
  });

  it('extracts the lowercased extension', () => {
    expect(extensionOf('/dl/Show.S01E01.MKV')).toBe('mkv');
    expect(extensionOf('/dl/noext')).toBe('');
  });
});

describe('renderTvTarget', () => {
  const attribution = { seriesTitle: 'Show', seasonNumber: 1, episodes: [2] };

  it('lands in root/{series}/Season NN with the default format rendered', () => {
    const target = renderTvTarget(
      attribution,
      '/library',
      EPISODE_NAMING_DEFAULT_FORMAT,
      '/dl/Show.S01E02.1080p.mkv',
    );
    expect(target).toEqual({
      directory: '/library/Show/Season 01',
      // The null episode title renders empty; the trailing separator is
      // trimmed instead of landing a dangling " - ".
      fileName: 'Show - S01E02.mkv',
    });
  });

  it('renders multi-episode runs scene-style', () => {
    const target = renderTvTarget(
      { ...attribution, episodes: [2, 3] },
      '/library',
      EPISODE_NAMING_DEFAULT_FORMAT,
      '/dl/Show.S01E02E03.mkv',
    );
    expect(target.fileName).toBe('Show - S01E02E03.mkv');
  });

  it('renders long runs as a range the parser reads back', () => {
    const render = (episodes: number[]) =>
      renderTvTarget(
        { ...attribution, episodes },
        '/library',
        EPISODE_NAMING_DEFAULT_FORMAT,
        '/dl/x.mkv',
      ).fileName;
    const run = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, index) => from + index);

    expect(render(run(1, 3))).toBe('Show - S01E01E02E03.mkv');
    expect(render(run(1, 10))).toBe('Show - S01E01-E10.mkv');
    expect(render([...run(1, 4), 6])).toBe('Show - S01E01-E04E06.mkv');
    expect(render(run(1000, 1050))).toBe('Show - S01E1000-E1050.mkv');
    for (const episodes of [run(1, 10), [...run(1, 4), 6], [2, ...run(5, 9)], run(1000, 1050)]) {
      expect(attributeTvFile(render(episodes))).toMatchObject({ kind: 'parsed', episodes });
    }
  });

  it('follows a configured format', () => {
    const target = renderTvTarget(
      attribution,
      '/library',
      '{series} S{season:00}E{episode:00}',
      '/dl/x.mkv',
    );
    expect(target.fileName).toBe('Show S01E02.mkv');
  });

  it('sanitizes the series segment for the directory', () => {
    const target = renderTvTarget(
      { seriesTitle: 'AC/DC: Live', seasonNumber: 2, episodes: [1] },
      '/library',
      '{series}',
      '/dl/x.mkv',
    );
    expect(target.directory).toBe('/library/AC DC Live/Season 02');
  });
});

describe('renderMovieTarget', () => {
  it('lands in root/{title} ({year}) with the default format rendered', () => {
    const target = renderMovieTarget(
      { title: 'The Matrix', year: 1999 },
      '/library',
      MOVIE_NAMING_DEFAULT_FORMAT,
      '/dl/the.matrix.1999.1080p.mkv',
    );
    expect(target).toEqual({
      directory: '/library/The Matrix (1999)',
      fileName: 'The Matrix (1999).mkv',
    });
  });

  it('omits the year suffix when there is no year', () => {
    const target = renderMovieTarget({ title: 'Movie', year: null }, '/library', '{movie}', '/dl/movie.mkv');
    expect(target.directory).toBe('/library/Movie');
    expect(target.fileName).toBe('Movie.mkv');
  });
});

describe('renderMusicTarget', () => {
  const attribution = {
    artist: 'Daft Punk',
    album: 'Discovery',
    albumYear: 2001,
    discNumber: null,
    trackNumber: 1,
    title: 'One More Time',
  };

  it('lands in root/{artist}/{album} (YYYY)', () => {
    const target = renderMusicTarget(attribution, '/library', MUSIC_NAMING_DEFAULT_FORMAT, '/dl/x.mp3');
    expect(target.directory).toBe('/library/Daft Punk/Discovery (2001)');
    expect(target.fileName).toBe('Daft Punk - Discovery - 01 - One More Time.mp3');
  });

  it('gives each disc a folder of its own', () => {
    const target = renderMusicTarget(
      { ...attribution, discNumber: 2 },
      '/library',
      MUSIC_NAMING_DEFAULT_FORMAT,
      '/dl/x.mp3',
    );
    expect(target.directory).toBe('/library/Daft Punk/Discovery (2001)/CD2');
  });

  it('omits the year when there is none and trims empty placeholders', () => {
    const target = renderMusicTarget(
      { ...attribution, albumYear: null, title: null },
      '/library',
      MUSIC_NAMING_DEFAULT_FORMAT,
      '/dl/x.mp3',
    );
    expect(target.directory).toBe('/library/Daft Punk/Discovery');
    // "{artist} - {album} - {track:00} - {title}" with a null title trims
    // the trailing separators instead of landing a dangling " - ".
    expect(target.fileName).toBe('Daft Punk - Discovery - 01.mp3');
  });
});

describe('renderBookTarget', () => {
  it('lands in root/{author} with the default format rendered', () => {
    const target = renderBookTarget(
      { author: 'Rick Riordan', title: 'The Lost Hero', bookYear: null },
      '/library',
      BOOK_NAMING_DEFAULT_FORMAT,
      '/dl/x.epub',
    );
    expect(target).toEqual({
      directory: '/library/Rick Riordan',
      fileName: 'Rick Riordan - The Lost Hero.epub',
    });
  });

  it('trims the trailing separator when the title is missing', () => {
    const target = renderBookTarget(
      { author: 'Rick Riordan', title: null, bookYear: null },
      '/library',
      BOOK_NAMING_DEFAULT_FORMAT,
      '/dl/x.epub',
    );
    expect(target.fileName).toBe('Rick Riordan.epub');
  });
});

describe('effectiveFormat', () => {
  it('falls back to the shared defaults until a format is stored', () => {
    expect(effectiveFormat('tv', null)).toBe(EPISODE_NAMING_DEFAULT_FORMAT);
    expect(effectiveFormat('movies', null)).toBe(MOVIE_NAMING_DEFAULT_FORMAT);
    expect(effectiveFormat('music', null)).toBe(MUSIC_NAMING_DEFAULT_FORMAT);
    expect(effectiveFormat('books', null)).toBe(BOOK_NAMING_DEFAULT_FORMAT);
    expect(effectiveFormat('tv', '{series}')).toBe('{series}');
  });
});

describe('planTarget', () => {
  it('dispatches per module', () => {
    expect(
      planTarget('tv', '/dl/Show.S01E01.mkv', '/library', '{series} S{season:00}E{episode:00}'),
    ).toEqual({
      directory: '/library/Show/Season 01',
      fileName: 'Show S01E01.mkv',
    });
    expect(
      planTarget('movies', '/dl/The.Matrix.1999.mkv', '/library', '{movie} ({year})'),
    ).toEqual({
      directory: '/library/The Matrix (1999)',
      fileName: 'The Matrix (1999).mkv',
    });
    expect(
      planTarget(
        'music',
        '/dl/Artist - Album - 01 - Song.flac',
        '/library',
        '{artist} - {album} - {track:00} - {title}',
      ),
    ).toEqual({
      directory: '/library/Artist/Album',
      fileName: 'Artist - Album - 01 - Song.flac',
    });
    expect(
      planTarget('books', '/dl/Author - Title.epub', '/library', '{author} - {title}'),
    ).toEqual({
      directory: '/library/Author',
      fileName: 'Author - Title.epub',
    });
  });

  it('returns null for files the module cannot attribute', () => {
    expect(planTarget('tv', '/dl/random.mkv', '/library', '{series}')).toBeNull();
    expect(planTarget('books', '/dl/book.epub', '/library', '{author}')).toBeNull();
    expect(planTarget('music', '/dl/song.flac', '/library', '{title}')).toBeNull();
  });

  it('honors the grab scope for music and books placement (#280)', () => {
    expect(
      planTarget(
        'music',
        'Radiohead - OK Computer (1997) [FLAC]/01 - Airbag.flac',
        '/library',
        MUSIC_NAMING_DEFAULT_FORMAT,
        { musicScope: { artist: 'Radiohead', album: 'OK Computer', albumYear: 1997 } },
      ),
    ).toEqual({
      directory: '/library/Radiohead/OK Computer (1997)',
      fileName: 'Radiohead - OK Computer - 01 - Airbag.flac',
    });
    expect(
      planTarget('books', 'Dune (epub)/dune.epub', '/library', BOOK_NAMING_DEFAULT_FORMAT, {
        bookScope: { author: 'Frank Herbert', title: 'Dune', bookYear: 1965 },
      }),
    ).toEqual({
      directory: '/library/Frank Herbert',
      fileName: 'Frank Herbert - Dune.epub',
    });
  });

  it('skips what nothing can attribute, scope or no scope (#280)', () => {
    expect(
      planTarget('books', 'Dune (epub)/dune.epub', '/library', BOOK_NAMING_DEFAULT_FORMAT),
    ).toBeNull();
  });
});