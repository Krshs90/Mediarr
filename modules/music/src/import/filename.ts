/**
 * Music track filename/path parse rules (issue #160) — pure logic, no I/O.
 *
 * The music import engine attributes tracks from synced media-server audio
 * items. The walker reports file paths, track numbers (IndexNumber) and
 * disc numbers (ParentIndexNumber), but not album/artist NAMES for music
 * items — so this module recovers them from the file layout, in the same
 * spirit as the TV module's filename rules (#87/#98): media-server data
 * always wins; the filename and directory structure are the fallback.
 *
 * Supported patterns, in priority order:
 *   - four-token filenames: "<artist> - <album> - <NN> - <title>.<ext>"
 *     (the Kodi-style convention the tracked libraries use), original
 *     case preserved so exact-title matching works against tracked rows;
 *   - "<NN> - <title>.<ext>" when the four-token shape is absent;
 *   - directory structure "<...>/<artist>/<album> (<year>)/<file>" for
 *     anything the filename doesn't carry.
 *
 * Everything absent is reported as null — the engine turns the holes into
 * static reason codes (no_artist, no_album, no_track_number). Nothing is
 * ever guessed across fields.
 */

export interface MusicPathParse {
  artist: string | null;
  album: string | null;
  /** Year from the album directory's trailing "(YYYY)"; null when absent. */
  albumYear: number | null;
  /** Track position from a leading number token; null when absent. */
  trackNumber: number | null;
}

function splitPath(path: string): string[] {
  // Empty segments are noise: a leading '/' (absolute paths) must not
  // count as a directory level.
  return path.replaceAll('\\', '/').split('/').filter((segment) => segment !== '');
}

function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * Four-token Kodi-style track: artist, album, position, title. Lazy
 * segments keep the FIRST " - NN - " split canonical, so an album that
 * contains a number ("The 1975 - 1975 - 01 - The 1975") still splits at
 * the position token. The title group is required by the shape but the
 * engine uses the server-reported title, never this one.
 */
const FOUR_TOKEN_PATTERN =
  /^(?<artist>.+?) - (?<album>.+?) - (?<track>\d{1,3}) - (?<title>.+)$/;

/** "<NN> - <title>" when the four-token shape is absent. */
const LEADING_TRACK_PATTERN = /^(?<track>\d{1,3}) - (?<title>.+)$/;

/** Trailing "(1999)" on an album directory — the 18/19/20 prefix keeps
 *  arbitrary bracketed noise out, mirroring the movie year rules. */
const YEAR_SUFFIX_PATTERN = /\s\(((?:18|19|20)\d{2})\)$/;

export function parseMusicTrackPath(path: string): MusicPathParse {
  const segments = splitPath(path);
  const fileName = stripExtension(segments[segments.length - 1] ?? '');
  const directories = segments.slice(0, -1);

  let artist: string | null = null;
  let album: string | null = null;
  let albumYear: number | null = null;
  let trackNumber: number | null = null;

  const fourToken = FOUR_TOKEN_PATTERN.exec(fileName);
  if (fourToken !== null && fourToken.groups !== undefined) {
    artist = trimToNull(fourToken.groups.artist);
    album = trimToNull(fourToken.groups.album);
    trackNumber = Number(fourToken.groups.track);
  } else {
    const leading = LEADING_TRACK_PATTERN.exec(fileName);
    if (leading !== null && leading.groups !== undefined) {
      trackNumber = Number(leading.groups.track);
    }
  }

  // Directory fallback: "<...>/<artist>/<album> (<year>)/<file>". The
  // filename wins on whatever it carried; directories fill the holes.
  // BOTH directory levels are required — a file sitting directly under a
  // single directory is never attributed to that folder's name.
  const albumDir = directories.length > 1 ? (directories[directories.length - 1] ?? '') : '';
  const artistDir = directories.length > 1 ? (directories[directories.length - 2] ?? '') : '';
  const yearMatch = YEAR_SUFFIX_PATTERN.exec(albumDir);
  if (yearMatch !== null) {
    albumYear = Number(yearMatch[1]);
    if (album === null) {
      album = trimToNull(albumDir.replace(YEAR_SUFFIX_PATTERN, ''));
    }
  } else if (album === null) {
    album = trimToNull(albumDir);
  }
  if (artist === null) {
    artist = trimToNull(artistDir);
  }

  return { artist, album, albumYear, trackNumber };
}

function trimToNull(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}