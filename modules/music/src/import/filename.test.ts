import { describe, expect, it } from 'vitest';
import { parseMusicTrackPath } from './filename.js';

describe('parseMusicTrackPath — filenames', () => {
  it('parses the Kodi-style four-token name, original case preserved', () => {
    expect(
      parseMusicTrackPath('/data/media/music/The Beatles - Please Please Me - 01 - Love Me Do.mp3'),
    ).toEqual({
      artist: 'The Beatles',
      album: 'Please Please Me',
      albumYear: null,
      trackNumber: 1,
    });
  });

  it('splits the four-token shape at the FIRST position token when the album is a number', () => {
    expect(parseMusicTrackPath('The 1975 - 1975 - 01 - The 1975.flac')).toEqual({
      artist: 'The 1975',
      album: '1975',
      albumYear: null,
      trackNumber: 1,
    });
  });

  it('falls back to the leading track token when the four-token shape is absent', () => {
    expect(parseMusicTrackPath('01 - One More Time.mp3')).toEqual({
      artist: null,
      album: null,
      albumYear: null,
      trackNumber: 1,
    });
  });

  it('reports a null track number when the filename carries no position', () => {
    expect(parseMusicTrackPath('track01.flac')).toEqual({
      artist: null,
      album: null,
      albumYear: null,
      trackNumber: null,
    });
  });
});

describe('parseMusicTrackPath — directories', () => {
  it('recovers artist/album/year from the Kodi-style directory layout', () => {
    expect(
      parseMusicTrackPath('/data/media/music/Daft Punk/Discovery (2001)/01 - One More Time.mp3'),
    ).toEqual({
      artist: 'Daft Punk',
      album: 'Discovery',
      albumYear: 2001,
      trackNumber: 1,
    });
  });

  it('uses the album directory without a year suffix when present', () => {
    expect(parseMusicTrackPath('/data/media/music/Radiohead/OK Computer/03 - Airbag.mp3')).toEqual({
      artist: 'Radiohead',
      album: 'OK Computer',
      albumYear: null,
      trackNumber: 3,
    });
  });

  it('never lets filename tokens be overwritten by directories', () => {
    expect(
      parseMusicTrackPath(
        '/data/media/music/Wrong Artist/Wrong Album/Other Artist - Some Album - 12 - Track.mp3',
      ),
    ).toEqual({
      artist: 'Other Artist',
      album: 'Some Album',
      albumYear: null,
      trackNumber: 12,
    });
  });

  it('requires BOTH directory levels — a file under a single directory is not attributed to it', () => {
    expect(parseMusicTrackPath('/library/01 - Song.mp3')).toEqual({
      artist: null,
      album: null,
      albumYear: null,
      trackNumber: 1,
    });
  });

  it('keeps bracketed noise out of the year and out of the album name', () => {
    const parsed = parseMusicTrackPath('/data/media/music/Artist/Album (best of)/01 - Song.mp3');
    expect(parsed.albumYear).toBeNull();
    expect(parsed.album).toBe('Album (best of)');
  });

  it('stays inside the 18xx–20xx year range', () => {
    expect(parseMusicTrackPath('/m/Artist/Album (1799)/01 - Song.mp3').albumYear).toBeNull();
    expect(parseMusicTrackPath('/m/Artist/Album (2100)/01 - Song.mp3').albumYear).toBeNull();
    expect(parseMusicTrackPath('/m/Artist/Album (1985)/01 - Song.mp3').albumYear).toBe(1985);
  });

  it('handles Windows-style paths', () => {
    expect(
      parseMusicTrackPath('C:\\music\\Daft Punk\\Discovery (2001)\\01 - One More Time.mp3'),
    ).toEqual({
      artist: 'Daft Punk',
      album: 'Discovery',
      albumYear: 2001,
      trackNumber: 1,
    });
  });
});