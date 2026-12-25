import { describe, expect, it } from 'vitest';
import {
  indexLooseTrackNumbers,
  musicFolderKey,
  parseMusicQuality,
  parseMusicReleaseQuality,
  parseMusicTrackPath,
} from './filename.js';

describe('parseMusicTrackPath — filenames', () => {
  it('parses the Kodi-style four-token name, original case preserved', () => {
    expect(
      parseMusicTrackPath('/data/media/music/The Beatles - Please Please Me - 01 - Love Me Do.mp3'),
    ).toEqual({
      artist: 'The Beatles',
      album: 'Please Please Me',
      albumYear: null,
      trackNumber: 1,
      discNumber: null,
      title: 'Love Me Do',
    });
  });

  it('splits the four-token shape at the FIRST position token when the album is a number', () => {
    expect(parseMusicTrackPath('The 1975 - 1975 - 01 - The 1975.flac')).toEqual({
      artist: 'The 1975',
      album: '1975',
      albumYear: null,
      trackNumber: 1,
      discNumber: null,
      title: 'The 1975',
    });
  });

  it('falls back to the leading track token when the four-token shape is absent', () => {
    expect(parseMusicTrackPath('01 - One More Time.mp3')).toEqual({
      artist: null,
      album: null,
      albumYear: null,
      trackNumber: 1,
      discNumber: null,
      title: 'One More Time',
    });
    expect(parseMusicTrackPath('01. Airbag.flac')).toEqual({
      artist: null,
      album: null,
      albumYear: null,
      trackNumber: 1,
      discNumber: null,
      title: 'Airbag',
    });
    expect(parseMusicTrackPath('01 Airbag.flac')).toEqual({
      artist: null,
      album: null,
      albumYear: null,
      trackNumber: 1,
      discNumber: null,
      title: 'Airbag',
    });
  });

  it('reports a null track number when the filename carries no position', () => {
    expect(parseMusicTrackPath('track01.flac')).toEqual({
      artist: null,
      album: null,
      albumYear: null,
      trackNumber: null,
      discNumber: null,
      title: null,
    });
  });
});

describe('parseMusicTrackPath — loosely numbered filenames', () => {
  it.each(['1-01 Airbag', '1-02 Paranoid Android', '01-02 - Song', '1.02 Song', '01 -02 Song'])(
    'never reads the disc of "%s" as the track',
    (name) => {
      expect(
        parseMusicTrackPath(`/m/Artist/Album/${name}.flac`, { folderNumbers: new Set([1, 2]) }),
      ).toMatchObject({ trackNumber: null, title: null });
    },
  );

  it.each(['99 Problems', '50 Cent - In Da Club', '7 Rings', '22-Pistepirkko'])(
    'leaves the number in "%s" when no other file continues the sequence',
    (name) => {
      const path = `/m/Artist/Album/${name}.mp3`;
      const numbers = indexLooseTrackNumbers([path, '/m/Artist/Album/01 Intro.mp3']);
      expect(
        parseMusicTrackPath(path, { folderNumbers: numbers.get(musicFolderKey(path)) }),
      ).toMatchObject({ trackNumber: null, title: null });
    },
  );

  it('reads unpadded and two-digit positions from the folder sequence', () => {
    const paths = ['1 One', '2 Two', '9 Nine', '10 Ten', '11 99 Problems'].map(
      (name) => `/m/Artist/Album/${name}.mp3`,
    );
    const numbers = indexLooseTrackNumbers(paths);
    expect(
      paths.map((path) => {
        const parsed = parseMusicTrackPath(path, {
          folderNumbers: numbers.get(musicFolderKey(path)),
        });
        return [parsed.trackNumber, parsed.title];
      }),
    ).toEqual([
      [1, 'One'],
      [2, 'Two'],
      [9, 'Nine'],
      [10, 'Ten'],
      [11, '99 Problems'],
    ]);
  });

  it('never takes the sequence from another folder', () => {
    const numbers = indexLooseTrackNumbers(['/m/A/One/98 Song.mp3', '/m/A/Two/99 Problems.mp3']);
    expect(numbers.get(musicFolderKey('/m/A/Two/99 Problems.mp3'))).toEqual(new Set([99]));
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
      discNumber: null,
      title: 'One More Time',
    });
  });

  it('splits single-folder "Artist - Album (Year) [Format]" torrent layouts', () => {
    expect(
      parseMusicTrackPath(
        '/downloads/music/Radiohead - OK Computer (1997) [FLAC]/01. Airbag.flac',
        { releaseFolder: true },
      ),
    ).toEqual({
      artist: 'Radiohead',
      album: 'OK Computer',
      albumYear: 1997,
      trackNumber: 1,
      discNumber: null,
      title: 'Airbag',
    });
  });

  it.each([
    ['Radiohead/1997 - OK Computer', 'Radiohead', '1997 - OK Computer'],
    ['Pink Floyd/The Wall - Disc 1', 'Pink Floyd', 'The Wall - Disc 1'],
  ])('keeps the parent folder as the artist of %s', (folder, artist, album) => {
    expect(parseMusicTrackPath(`/data/media/music/${folder}/03 - Song.mp3`)).toMatchObject({
      artist,
      album,
    });
  });

  it.each([
    ['OK Computer [FLAC]', 'OK Computer'],
    ['OK Computer [WEB] [FLAC 24-96]', 'OK Computer'],
    ['OK Computer [MP3-320]', 'OK Computer'],
    ['OK Computer [24bit-44.1kHz]', 'OK Computer'],
    ['OK Computer [Deluxe Edition]', 'OK Computer [Deluxe Edition]'],
    ['OK Computer [Deluxe Edition] [FLAC]', 'OK Computer [Deluxe Edition]'],
    ['Weezer [Blue Album]', 'Weezer [Blue Album]'],
    ['OK Computer [Live]', 'OK Computer [Live]'],
  ])('strips release tags but not edition names: %s', (folder, album) => {
    expect(parseMusicTrackPath(`/m/Artist/${folder}/01 - Song.mp3`).album).toBe(album);
  });

  it('uses the album directory without a year suffix when present', () => {
    expect(parseMusicTrackPath('/data/media/music/Radiohead/OK Computer/03 - Airbag.mp3')).toEqual({
      artist: 'Radiohead',
      album: 'OK Computer',
      albumYear: null,
      trackNumber: 3,
      discNumber: null,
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
      discNumber: null,
      title: 'Track',
    });
  });

  it('requires BOTH directory levels — a file under a single directory is not attributed to it', () => {
    expect(parseMusicTrackPath('/library/01 - Song.mp3')).toEqual({
      artist: null,
      album: null,
      albumYear: null,
      trackNumber: 1,
      discNumber: null,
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

  it('skips disc subfolders like CD1 when resolving artist and album (#300)', () => {
    expect(parseMusicTrackPath('/music/Pink Floyd/The Wall (1979)/CD1/01 - In the Flesh.flac')).toEqual({
      artist: 'Pink Floyd',
      album: 'The Wall',
      albumYear: 1979,
      trackNumber: 1,
      discNumber: 1,
      title: 'In the Flesh',
    });
  });

  it('keeps the number of the disc folder it skips', () => {
    for (const [folder, discNumber] of [['CD2', 2], ['Disc 3', 3], ['disk 01', 1]] as const) {
      expect(
        parseMusicTrackPath(`/music/Pink Floyd/The Wall (1979)/${folder}/01 - Hey You.flac`),
      ).toMatchObject({ artist: 'Pink Floyd', album: 'The Wall', discNumber });
    }
  });

  it('takes an album named "CD1" for the album when the library root says so', () => {
    const libraryRoots = ['/data', '/data/media/music/'];
    expect(
      parseMusicTrackPath('/data/media/music/Pink Floyd/CD1/01 - Time.flac', { libraryRoots }),
    ).toMatchObject({ artist: 'Pink Floyd', album: 'CD1', discNumber: null });
    expect(
      parseMusicTrackPath('/data/media/music/Pink Floyd/The Wall/CD1/01 - Time.flac', {
        libraryRoots,
      }),
    ).toMatchObject({ artist: 'Pink Floyd', album: 'The Wall', discNumber: 1 });
  });

  it('ignores library roots that do not hold the file', () => {
    expect(
      parseMusicTrackPath('/music/Pink Floyd/The Wall/CD1/01 - Time.flac', {
        libraryRoots: ['/mus', '/other/music/Pink Floyd'],
      }),
    ).toMatchObject({ artist: 'Pink Floyd', album: 'The Wall', discNumber: 1 });
  });

  it('handles Windows-style paths', () => {
    expect(
      parseMusicTrackPath('C:\\music\\Daft Punk\\Discovery (2001)\\01 - One More Time.mp3'),
    ).toEqual({
      artist: 'Daft Punk',
      album: 'Discovery',
      albumYear: 2001,
      trackNumber: 1,
      discNumber: null,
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

  it('prefers bracketed format tags over matching words in the album title (#300)', () => {
    expect(parseMusicReleaseQuality('Eric Prydz - Opus (2016) [FLAC]')?.format).toBe('flac');
  });
});