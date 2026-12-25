import { describe, expect, it } from 'vitest';
import {
  attributeBookFile,
  attributeMovieFile,
  attributeMusicFile,
  attributeTvFile,
  isSingleAlbum,
  isSingleBook,
} from './attribution.js';

describe('attributeTvFile', () => {
  it('attributes a numbered episode file', () => {
    expect(attributeTvFile('/dl/Show.S01E02.1080p.WEB-DL.mkv')).toEqual({
      kind: 'parsed',
      seriesTitle: 'Show',
      seasonNumber: 1,
      episodes: [2],
    });
  });

  it('keeps multi-episode runs as one attribution', () => {
    expect(attributeTvFile('/dl/Show.S01E02E03.mkv')).toEqual({
      kind: 'parsed',
      seriesTitle: 'Show',
      seasonNumber: 1,
      episodes: [2, 3],
    });
  });

  it('reports unparsed when the file carries no series or numbering', () => {
    expect(attributeTvFile('/dl/random.mkv')).toEqual({ kind: 'unparsed' });
    // Numbering with nothing before it: parseSeriesTitle cuts at the
    // episode token and nothing survives → unparsed, never guessed.
    expect(attributeTvFile('/dl/S01E01.mkv')).toEqual({ kind: 'unparsed' });
  });
});

describe('attributeMovieFile', () => {
  it('attributes a release-name movie file', () => {
    expect(attributeMovieFile('/dl/The.Matrix.1999.1080p.BluRay.x264.mkv')).toEqual({
      kind: 'parsed',
      title: 'The Matrix',
      year: 1999,
    });
  });

  it('attributes without a year when there is none', () => {
    expect(attributeMovieFile('/dl/Movie.Name.1080p.WEB-DL.mkv')).toEqual({
      kind: 'parsed',
      title: 'Movie Name',
      year: null,
    });
  });

  it('reports unparsed when nothing survives cleanup', () => {
    expect(attributeMovieFile('/dl/1080p.WEB-DL.mkv')).toEqual({ kind: 'unparsed' });
  });
});

describe('attributeMusicFile', () => {
  it('attributes a four-token track', () => {
    expect(
      attributeMusicFile('/dl/The Beatles - Please Please Me - 01 - Love Me Do.flac'),
    ).toEqual({
      kind: 'parsed',
      artist: 'The Beatles',
      album: 'Please Please Me',
      albumYear: null,
      discNumber: null,
      trackNumber: 1,
      title: 'Love Me Do',
    });
  });

  it('attributes from directory structure when the filename has tokens', () => {
    expect(
      attributeMusicFile('/dl/Daft Punk/Discovery (2001)/01 - One More Time.mp3'),
    ).toEqual({
      kind: 'parsed',
      artist: 'Daft Punk',
      album: 'Discovery',
      albumYear: 2001,
      discNumber: null,
      trackNumber: 1,
      title: 'One More Time',
    });
  });

  it('imports tracks without positions — placement needs artist+album, not the engine rule', () => {
    expect(attributeMusicFile('/dl/Artist/Album/song.flac')).toEqual({
      kind: 'parsed',
      artist: 'Artist',
      album: 'Album',
      albumYear: null,
      discNumber: null,
      trackNumber: null,
      title: null,
    });
  });

  it('reports unparsed when artist or album is missing', () => {
    expect(attributeMusicFile('/dl/01 - Song.mp3')).toEqual({ kind: 'unparsed' });
    expect(attributeMusicFile('/dl/song.flac')).toEqual({ kind: 'unparsed' });
  });
});

describe('attributeBookFile', () => {
  it('attributes a two-token book file', () => {
    expect(attributeBookFile('/dl/Rick Riordan - The Lost Hero.epub')).toEqual({
      kind: 'parsed',
      author: 'Rick Riordan',
      title: 'The Lost Hero',
      bookYear: null,
    });
  });

  it('attributes from directory structure', () => {
    expect(attributeBookFile('/dl/Rick Riordan/The Lost Hero/The Lost Hero.epub')).toEqual({
      kind: 'parsed',
      author: 'Rick Riordan',
      title: 'The Lost Hero',
      bookYear: null,
    });
  });

  it('reports unparsed when the author is missing', () => {
    expect(attributeBookFile('/dl/book.epub')).toEqual({ kind: 'unparsed' });
  });
});

describe('attributeMusicFile — grab scope (#280)', () => {
  it('places the file under the recorded album, whatever the folder says', () => {
    expect(
      attributeMusicFile('Radiohead - OK Computer (1997) [FLAC]/01 - Airbag.flac', {
        artist: 'Radiohead',
        album: 'OK Computer',
        albumYear: 1997,
      }),
    ).toEqual({
      kind: 'parsed',
      artist: 'Radiohead',
      album: 'OK Computer',
      albumYear: 1997,
      discNumber: null,
      trackNumber: 1,
      title: 'Airbag',
    });
  });

  it('keeps the filename track data and falls back to a parsed year', () => {
    expect(
      attributeMusicFile('AlbumOnly/02 - Track Two.flac', {
        artist: 'Some Artist',
        album: 'Some Album',
        albumYear: null,
      }),
    ).toEqual({
      kind: 'parsed',
      artist: 'Some Artist',
      album: 'Some Album',
      albumYear: null,
      discNumber: null,
      trackNumber: 2,
      title: 'Track Two',
    });
  });
});

describe('attributeBookFile — grab scope (#280)', () => {
  it('places the book under the recorded author even in a flat folder', () => {
    expect(
      attributeBookFile('Dune (epub)/dune.epub', {
        author: 'Frank Herbert',
        title: 'Dune',
        bookYear: 1965,
      }),
    ).toEqual({ kind: 'parsed', author: 'Frank Herbert', title: 'Dune', bookYear: 1965 });
  });

  it('attributes within the torrent folder: one directory names nobody', () => {
    // The relative path a book download carries: a single directory names
    // the book, not its author — unparsed, never the download directory.
    expect(attributeBookFile('Dune (epub)/dune.epub')).toEqual({ kind: 'unparsed' });
    expect(attributeBookFile('Frank Herbert/Dune (1965)/dune.epub')).toEqual({
      kind: 'parsed',
      author: 'Frank Herbert',
      title: 'Dune',
      bookYear: 1965,
    });
  });
});

describe('isSingleAlbum (#280)', () => {
  it.each([
    ['one folder', ['Album/01 - A.flac', 'Album/02 - B.flac'], true],
    ['loose files', ['01 - A.flac', '02 - B.flac'], true],
    ['disc folders', ['Album/CD1/01 - A.flac', 'Album/Disc 2/01 - B.flac'], true],
    ['a bonus folder in the album', ['Album/01 - A.flac', 'Album/Bonus/01 - B.flac'], true],
    ['two albums', ['Artist/One (1994)/01 - A.flac', 'Artist/Two (1996)/01 - B.flac'], false],
    ['an album name that prefixes another', ['X/Live/01 - A.flac', 'X/Live 2/01 - B.flac'], false],
  ])('%s', (_label, paths, expected) => {
    expect(isSingleAlbum(paths)).toBe(expected);
  });
});

describe('isSingleBook (#280)', () => {
  it.each([
    ['one file', ['Dune/dune.epub'], true],
    ['one book in several formats', ['Dune/dune.epub', 'Dune/dune.mobi'], true],
    ['two books', ['Saga/Dune.epub', 'Saga/Children of Dune.EPUB'], false],
  ])('%s', (_label, paths, expected) => {
    expect(isSingleBook(paths)).toBe(expected);
  });
});
