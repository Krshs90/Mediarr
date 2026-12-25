/**
 * Music track filename/path + release-title parse rules (issues #160,
 * #161) — pure logic, no I/O.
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

import { MUSIC_QUALITY_FORMATS, type MusicFileQuality } from '@mediarr/shared';

export interface MusicPathParse {
  artist: string | null;
  album: string | null;
  /** Year from the album directory's trailing "(YYYY)"; null when absent. */
  albumYear: number | null;
  /** Track position from a leading number token; null when absent. */
  trackNumber: number | null;
  /** Disc from a skipped "CD2" folder; null when the path names none. */
  discNumber: number | null;
  /**
   * Track title from the filename token (#32 download import): the title
   * group of the four-token shape, or of "<NN> - <title>". Null when the
   * filename carries no title token — the download import renders the
   * placeholder empty in that case. The import engine never uses this
   * field; it attributes titles from server-reported data (#160).
   */
  title: string | null;
}

/**
 * Quality grading (issue #41) — the music half of the filename rules:
 * the file EXTENSION maps to the shared format vocabulary, and an
 * explicit "NNNkbps" token records the bitrate. Anything else is null:
 * an unknown extension is never guessed into a format, and a bitrate is
 * never inferred from surrounding numbers (years and track positions are
 * not bitrates).
 */

/**
 * Extension → catalog format. `.m4a` maps to aac: the container's
 * conventional payload (Apple's ALAC-in-m4a is rare and indistinguishable
 * from the extension alone — mapping it would be a guess).
 */
const FORMAT_BY_EXTENSION: Record<string, MusicFileQuality['format']> = {
  flac: 'flac',
  alac: 'alac',
  m4a: 'aac',
  wav: 'wav',
  aiff: 'aiff',
  aif: 'aiff',
  mp3: 'mp3',
  aac: 'aac',
  ogg: 'ogg',
  oga: 'ogg',
  opus: 'opus',
};

/** An explicit bitrate token ("320kbps", "192 kbps") — the only source. */
const KBPS_TOKEN = /(\d{2,4})\s*kbps/i;

export function parseMusicQuality(filePath: string): MusicFileQuality | null {
  const segments = splitPath(filePath);
  const fileName = segments[segments.length - 1] ?? '';
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) {
    return null;
  }
  const extension = fileName.slice(dot + 1).toLowerCase();
  // eslint-disable-next-line security/detect-object-injection -- FORMAT_BY_EXTENSION is a static code-managed map; an unknown extension yields undefined and is rejected
  const format = FORMAT_BY_EXTENSION[extension];
  if (format === undefined) {
    return null;
  }
  const baseName = fileName.slice(0, dot);
  const kbps = KBPS_TOKEN.exec(baseName);
  const bitrateKbps = kbps !== null ? Number(kbps[1]) : null;
  return { format, bitrateKbps, gradedFrom: 'filename' };
}

/**
 * Release-title quality grading (#161) — the wanted-album sweep's gate.
 * A release title carries the format as a standalone token ("[FLAC]",
 * "- MP3", "MP3-320"); the pattern is built from the code-managed format
 * catalog (#41), never user input, and word boundaries keep format words
 * inside album titles ("Wavering") from grading. The first token wins —
 * the same deterministic tie-break the file grader and the movies quality
 * matrix use. An explicit bitrate token ("320kbps") records bitrateKbps
 * like the file grader does; a bare "320" after a format is never guessed
 * as a bitrate. A title with no format token grades null: the sweep never
 * auto-grabs an ungraded release, and the result carries MUSIC_FILE_QUALITY
 * because the sweep grades releases through the same allow-list check
 * files use (the release title IS the downloaded content's name).
 */
// eslint-disable-next-line security/detect-non-literal-regexp -- MUSIC_QUALITY_FORMATS is a static, code-managed catalog constant from @mediarr/shared
const RELEASE_FORMAT_PATTERN = new RegExp(`\\b(${MUSIC_QUALITY_FORMATS.join('|')})\\b`, 'i');

export function parseMusicReleaseQuality(releaseTitle: string): MusicFileQuality | null {
  // Check bracketed release tags first so a title word like "Opus" in
  // "Eric Prydz - Opus (2016) [FLAC]" does not beat the real format tag (#300).
  const bracketParts: string[] = [];
  let searchFrom = 0;
  while (searchFrom < releaseTitle.length) {
    const open = releaseTitle.indexOf('[', searchFrom);
    if (open === -1) break;
    const close = releaseTitle.indexOf(']', open + 1);
    if (close === -1) break;
    if (close > open + 1) {
      bracketParts.push(releaseTitle.slice(open + 1, close));
    }
    searchFrom = close + 1;
  }
  const bracketed = bracketParts.join(' ');
  const token = (
    (bracketed !== '' ? RELEASE_FORMAT_PATTERN.exec(bracketed)?.[1] : undefined) ??
    RELEASE_FORMAT_PATTERN.exec(releaseTitle)?.[1]
  )?.toLowerCase();
  const format = MUSIC_QUALITY_FORMATS.find((value) => value === token) ?? null;
  if (format === null) {
    return null;
  }
  const kbps = KBPS_TOKEN.exec(releaseTitle);
  const bitrateKbps = kbps !== null ? Number(kbps[1]) : null;
  return { format, bitrateKbps, gradedFrom: 'filename' };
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

/** "<NN> - <title>" or "<NN>. <title>": the separator alone marks a position. */
const LEADING_TRACK_PATTERN = /^(?<track>\d{1,3})(?: - |\.\s+)(?<title>.+)$/;

/**
 * "<NN> <title>", "<NN>-<title>" and "<NN>.<title>": a position OR a title
 * that starts with a number ("99 Problems"), so a match only counts with
 * the evidence isTrackPosition asks for. A number glued to the separator
 * ("1-02 Title", "1.02 Title") is a disc-track pair and never matches: the
 * first number is the disc, not the track.
 */
const LOOSE_TRACK_PATTERN =
  /^(?<track>\d{1,3})(?:\s*-\s+|\s*-(?![\s\d])|\.(?![\s\d])|\s+(?![\s-]))(?<title>.+)$/;

/** A trailing "[...]" group on an album folder; the content is judged by isReleaseTag. */
const TRAILING_BRACKET_PATTERN = /\s\[(?<tag>[^[\]]*)\]$/;

/** Words a release tag is made of besides the format catalog and the numbers below. */
const RELEASE_TAG_WORDS: ReadonlySet<string> = new Set([
  ...MUSIC_QUALITY_FORMATS,
  'lossless',
  'web',
  'cd',
  'cdrip',
  'webrip',
  'cbr',
  'vbr',
  'v0',
  'v2',
  '320',
  '256',
  '192',
  '128',
  'kbps',
  '16',
  '24',
  'bit',
  '44',
  '44.1',
  '48',
  '88.2',
  '96',
  '176.4',
  'khz',
]);

/** "320kbps", "24bit", "96kHz": a number with its unit attached. */
const RELEASE_TAG_UNIT_PATTERN = /^\d{2,4}(?:\.\d)?(?:kbps|bit|khz)$/;

/** "Artist - Album" folder convention used by single-folder music torrents. */
const ARTIST_ALBUM_DIR_PATTERN = /^(?<artist>.+?) - (?<album>.+)$/;

/** Disc subfolder ("CD1", "Disc 2", "Disk 01") nested under an album folder. */
const DISC_DIR_PATTERN = /^(?:cd|disc|disk)\s*(\d{1,2})$/i;

/** The disc a folder name stands for ("CD2" is 2); null for any other folder. */
export function discFolderNumber(folder: string): number | null {
  const match = DISC_DIR_PATTERN.exec(folder);
  return match === null ? null : Number(match[1]);
}

/** Trailing "(1999)" on an album directory — the 18/19/20 prefix keeps
 *  arbitrary bracketed noise out, mirroring the movie year rules. */
const YEAR_SUFFIX_PATTERN = /\s\(((?:18|19|20)\d{2})\)$/;

/** What the caller knows about a file beyond its path. */
export interface MusicPathOptions {
  /**
   * The file's folder is a release folder of its own (a torrent's top
   * folder), so "Artist - Album" names both. Leave it out where the parent
   * folder is the artist: there " - " is part of the album title
   * ("Radiohead/1997 - OK Computer").
   */
  releaseFolder?: boolean;
  /** This folder's entry of indexLooseTrackNumbers. */
  folderNumbers?: ReadonlySet<number> | undefined;
  /**
   * The folders of the library the file belongs to. They tell
   * "<artist>/CD1", an album of that name, from "<artist>/<album>/CD1":
   * the path alone can't say where the library ends and the artist begins.
   */
  libraryRoots?: readonly string[] | undefined;
}

/** The folder of a path, in the form indexLooseTrackNumbers keys by. */
export function musicFolderKey(path: string): string {
  return splitPath(path).slice(0, -1).join('/');
}

/**
 * The numbers each folder's loosely numbered files start with. One name
 * can't tell "10 Airbag" from "99 Problems"; its neighbours in the folder can.
 */
export function indexLooseTrackNumbers(
  paths: Iterable<string>,
): Map<string, ReadonlySet<number>> {
  const index = new Map<string, Set<number>>();
  for (const path of paths) {
    const segments = splitPath(path);
    const track = LOOSE_TRACK_PATTERN.exec(stripExtension(segments[segments.length - 1] ?? ''))
      ?.groups?.track;
    if (track === undefined) {
      continue;
    }
    const key = musicFolderKey(path);
    const numbers = index.get(key) ?? new Set<number>();
    numbers.add(Number(track));
    index.set(key, numbers);
  }
  return index;
}

/** Zero-padded ("01"), or in sequence with another file of the folder. */
function isTrackPosition(track: string, folderNumbers: ReadonlySet<number> | undefined): boolean {
  const position = Number(track);
  return (
    (track.length > 1 && track.startsWith('0')) ||
    folderNumbers?.has(position - 1) === true ||
    folderNumbers?.has(position + 1) === true
  );
}

/** Only format, bitrate and source words: "[Deluxe Edition]" names another album. */
function isReleaseTag(tag: string): boolean {
  const words = tag
    .toLowerCase()
    .split(/[\s,_/+-]+/)
    .filter((word) => word !== '');
  return (
    words.length > 0 &&
    words.every((word) => RELEASE_TAG_WORDS.has(word) || RELEASE_TAG_UNIT_PATTERN.test(word))
  );
}

function stripReleaseTags(folder: string): string {
  let name = folder.trim();
  for (;;) {
    const match = TRAILING_BRACKET_PATTERN.exec(name);
    if (match === null || !isReleaseTag(match.groups?.tag ?? '')) {
      return name;
    }
    name = name.slice(0, match.index).trim();
  }
}

/** How many of a file's folders lie inside its library; all of them when no root holds it. */
function libraryDepth(directories: readonly string[], roots: readonly string[]): number {
  let rootDepth = 0;
  for (const root of roots) {
    const segments = splitPath(root);
    if (segments.every((segment, index) => segment === directories.at(index))) {
      rootDepth = Math.max(rootDepth, segments.length);
    }
  }
  return directories.length - rootDepth;
}

export function parseMusicTrackPath(path: string, options: MusicPathOptions = {}): MusicPathParse {
  const segments = splitPath(path);
  const fileName = stripExtension(segments[segments.length - 1] ?? '');
  const directories = segments.slice(0, -1);

  let artist: string | null = null;
  let album: string | null = null;
  let albumYear: number | null = null;
  let trackNumber: number | null = null;
  let discNumber: number | null = null;
  let title: string | null = null;

  const fourToken = FOUR_TOKEN_PATTERN.exec(fileName);
  if (fourToken !== null && fourToken.groups !== undefined) {
    artist = trimToNull(fourToken.groups.artist);
    album = trimToNull(fourToken.groups.album);
    trackNumber = Number(fourToken.groups.track);
    title = trimToNull(fourToken.groups.title);
  } else {
    const leading = LEADING_TRACK_PATTERN.exec(fileName);
    if (leading !== null && leading.groups !== undefined) {
      trackNumber = Number(leading.groups.track);
      title = trimToNull(leading.groups.title);
    } else {
      const loose = LOOSE_TRACK_PATTERN.exec(fileName)?.groups;
      if (loose?.track !== undefined && isTrackPosition(loose.track, options.folderNumbers)) {
        trackNumber = Number(loose.track);
        title = trimToNull(loose.title);
      }
    }
  }

  // Directory fallback: "<...>/<artist>/<album> (<year>)/<file>". The
  // filename wins on whatever it carried; directories fill the holes.
  // BOTH directory levels are required — a file sitting directly under a
  // single directory is never attributed to that folder's name.
  // A disc folder is only skipped with an artist AND an album above it.
  if (libraryDepth(directories, options.libraryRoots ?? []) > 2) {
    discNumber = discFolderNumber(directories[directories.length - 1] ?? '');
  }
  const effectiveDirs = discNumber === null ? directories : directories.slice(0, -1);
  const albumDirRaw = effectiveDirs.length > 1 ? (effectiveDirs[effectiveDirs.length - 1] ?? '') : '';
  const artistDir = effectiveDirs.length > 1 ? (effectiveDirs[effectiveDirs.length - 2] ?? '') : '';
  const albumDirClean = stripReleaseTags(albumDirRaw);
  const yearMatch = YEAR_SUFFIX_PATTERN.exec(albumDirClean);
  const albumDirBase =
    yearMatch !== null ? albumDirClean.replace(YEAR_SUFFIX_PATTERN, '').trim() : albumDirClean;
  if (yearMatch !== null) {
    albumYear = Number(yearMatch[1]);
  }
  const splitAlbumDir =
    options.releaseFolder === true ? ARTIST_ALBUM_DIR_PATTERN.exec(albumDirBase) : null;
  if (splitAlbumDir !== null && splitAlbumDir.groups !== undefined) {
    if (artist === null) {
      artist = trimToNull(splitAlbumDir.groups.artist);
    }
    if (album === null) {
      album = trimToNull(splitAlbumDir.groups.album);
    }
  } else {
    if (album === null) {
      album = trimToNull(albumDirBase);
    }
    if (artist === null) {
      artist = trimToNull(artistDir);
    }
  }

  return { artist, album, albumYear, trackNumber, discNumber, title };
}

function trimToNull(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}