import { describe, expect, it } from 'vitest';
import { parseMusicQuality, parseMusicReleaseQuality, parseMusicTrackPath } from './filename.js';

describe('parseMusicTrackPath — filenames', () => {
  it('parses the Kodi-style four-token name, original case preserved', () => {
    expect(
      parseMusicTrackPath('/data/media/music/The Beatles - Please Please Me - 01 - Love Me Do.mp3'),
    ).toEqual({
      artist: 'The Beatles',
      album: 'Please Please Me',
      albumYear: null,
      trackNumber: 1,
      title: 'Love Me Do',
    });
  });

  it('splits the four-token shape at the FIRST position token when the album is a number', () => {
    expect(parseMusicTrackPath('The 1975 - 1975 - 01 - The 1975.flac')).toEqual({
      artist: 'The 1975',
      album: '1975',
      albumYear: null,
      trackNumber: 1,
      title: 'The 1975',
    });
  });

  it('falls back to the leading track token when the four-token shape is absent', () => {
    expect(parseMusicTrackPath('01 - One More Time.mp3')).toEqual({
      artist: null,
      album: null,
      albumYear: null,
      trackNumber: 1,
      title: 'One More Time',
    });
    expect(parseMusicTrackPath('01. Airbag.flac')).toEqual({
      artist: null,
      album: null,
      albumYear: null,
      trackNumber: 1,
      title: 'Airbag',
    });
    expect(parseMusicTrackPath('01 Airbag.flac')).toEqual({
      artist: null,
      album: null,
      albumYear: null,
      trackNumber: 1,
      title: 'Airbag',
    });
  });

  it('reports a null track number when the filename carries no position', () => {
    expect(parseMusicTrackPath('track01.flac')).toEqual({
      artist: null,
      album: null,
      albumYear: null,
      trackNumber: null,
      title: null,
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
      title: 'One More Time',
    });
  });

  it('splits single-folder "Artist - Album (Year) [Format]" torrent layouts', () => {
    expect(
      parseMusicTrackPath(
        '/downloads/music/Radiohead - OK Computer (1997) [FLAC]/01. Airbag.flac',
      ),
    ).toEqual({
      artist: 'Radiohead',
      album: 'OK Computer',
      albumYear: 1997,
      trackNumber: 1,
      title: 'Airbag',
    });
  });

  it('uses the album directory without a year suffix when present', () => {
    expect(parseMusicTrackPath('/data/media/music/Radiohead/OK Computer/03 - Airbag.mp3')).toEqual({
      artist: 'Radiohead',
      album: 'OK Computer',
      albumYear: null,
      trackNumber: 3,
      title: 'Airbag',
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
      title: 'Track',
    });
  });

  it('requires BOTH directory levels — a file under a single directory is not attributed to it', () => {
    expect(parseMusicTrackPath('/library/01 - Song.mp3')).toEqual({
      artist: null,
      album: null,
      albumYear: null,
      trackNumber: 1,
      title: 'Song',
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
      title: 'One More Time',
    });
  });
});

describe('parseMusicTrackPath — title token (#32 download import)', () => {
  it('extracts the title from the four-token shape', () => {
    expect(
      parseMusicTrackPath('The Beatles - Please Please Me - 01 - Love Me Do.flac').title,
    ).toBe('Love Me Do');
  });

  it('extracts the title from the leading-track shape', () => {
    expect(parseMusicTrackPath('01 - One More Time.mp3').title).toBe('One More Time');
  });

  it('reports null when the filename carries no title token — directories never invent one', () => {
    expect(parseMusicTrackPath('/m/Artist/Album (2001)/song.mp3').title).toBeNull();
    expect(parseMusicTrackPath('/m/Artist/Album/song.flac').title).toBeNull();
  });
});

describe('parseMusicQuality — extension + explicit bitrate only (issue #41)', () => {
  it('maps known extensions to catalog formats, case-insensitively', () => {
    expect(parseMusicQuality('/m/album/01 - Song.FLAC')).toEqual({
      format: 'flac',
      bitrateKbps: null,
      gradedFrom: 'filename',
    });
    expect(parseMusicQuality('/m/album/02 - Song.mp3')?.format).toBe('mp3');
    expect(parseMusicQuality('/m/album/03 - Song.m4a')?.format).toBe('aac');
    expect(parseMusicQuality('/m/album/04 - Song.opus')?.format).toBe('opus');
    expect(parseMusicQuality('/m/album/05 - Song.aiff')?.format).toBe('aiff');
    expect(parseMusicQuality('/m/album/06 - Song.aif')?.format).toBe('aiff');
  });

  it('records an explicit kbps token and nothing inferred from numbers', () => {
    expect(parseMusicQuality('/m/album/01 - Song 320kbps.mp3')?.bitrateKbps).toBe(320);
    expect(parseMusicQuality('/m/album/01 - Song 192 kbps.mp3')?.bitrateKbps).toBe(192);
    // Years, track numbers and other bare numbers are never bitrates.
    expect(parseMusicQuality('/m/album/1999 - 01 - Song (1963).mp3')?.bitrateKbps).toBeNull();
  });

  it('stays null for unknown extensions and missing extensions', () => {
    expect(parseMusicQuality('/m/album/01 - Song.xyz')).toBeNull();
    expect(parseMusicQuality('/m/album/01 - Song.wma')).toBeNull();
    expect(parseMusicQuality('/m/album/renamed-file')).toBeNull();
    // A dotfile is not an extension.
    expect(parseMusicQuality('/m/album/.hidden')).toBeNull();
  });

  it('grades lossless files with a null bitrate when none is stated', () => {
    expect(parseMusicQuality('/m/album/01 - Song.flac')).toEqual({
      format: 'flac',
      bitrateKbps: null,
      gradedFrom: 'filename',
    });
  });
});

describe('parseMusicReleaseQuality (#161 wanted album sweep)', () => {
  it('grades the release title\'s format token, case-insensitively', () => {
    expect(parseMusicReleaseQuality('Radiohead - Ok Computer (1997) [FLAC]')).toEqual({
      format: 'flac',
      bitrateKbps: null,
      gradedFrom: 'filename',
    });
    expect(parseMusicReleaseQuality('Radiohead - Ok Computer (1997) [flac]')?.format).toBe('flac');
    expect(parseMusicReleaseQuality('Daft Punk - Discovery (2001) - MP3')?.format).toBe('mp3');
    // The hyphen is a word boundary: "MP3-320" grades as mp3.
    expect(parseMusicReleaseQuality('Album - Track MP3-320')?.format).toBe('mp3');
  });

  it('grades the first format token and ignores format words inside titles', () => {
    // First token wins — the deterministic tie-break the file grader uses.
    expect(parseMusicReleaseQuality('FLAC album MP3 remix')?.format).toBe('flac');
    // "Wavering" contains "wav" but the word boundary keeps it ungraded.
    expect(parseMusicReleaseQuality('Some Band - Wavering (1997)')).toBeNull();
    expect(parseMusicReleaseQuality('AACident - No Format Here')).toBeNull();
  });

  it('records an explicit kbps token and never infers a bare number', () => {
    expect(parseMusicReleaseQuality('Album - Song 320kbps MP3')?.bitrateKbps).toBe(320);
    expect(parseMusicReleaseQuality('Album - Song 192 kbps MP3')?.bitrateKbps).toBe(192);
    // A bare "320" after a format is never guessed as a bitrate.
    expect(parseMusicReleaseQuality('Album - Song MP3 320')?.bitrateKbps).toBeNull();
    // Years and track numbers are not bitrates.
    expect(parseMusicReleaseQuality('1999 - 01 - Song (1963) FLAC')?.bitrateKbps).toBeNull();
  });

  it('stays null for titles without a format token — the sweep never guesses', () => {
    expect(parseMusicReleaseQuality('Radiohead - Ok Computer (1997)')).toBeNull();
    expect(parseMusicReleaseQuality('Radiohead - Ok Computer (1997) [REMASTERED]')).toBeNull();
  });
});