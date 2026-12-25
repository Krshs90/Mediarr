import { parseEpisodePath, parseSeriesTitle } from '@mediarr/module-tv';
import { parseMovieTitle, parseMovieYear } from '@mediarr/module-movies';
import { parseMusicTrackPath, type MusicPathOptions } from '@mediarr/module-music';
import { parseBookPath } from '@mediarr/module-books';

/**
 * Per-module attribution for files found under a download's save path
 * (#32) — the filename parsers each module already ships, repurposed for
 * downloads: where the import engines attribute from media-server data,
 * these attribute from file layout alone. Everything a layout can't carry
 * is reported as unparsed — the pipeline skips the file and counts it;
 * nothing is ever guessed across fields.
 *
 * Grab-scope attribution (#280): a music or book download that came from
 * a wanted-sweep grab is attributed to the album/book the grab recorded —
 * the tracked names outrank the folder guesses, because the folder above
 * a release is routinely the download directory itself ("music", never
 * an artist). The scope carries the entity names; the filename still
 * carries the track position and title, the only place they exist.
 */

export type TvAttribution =
  | { kind: 'parsed'; seriesTitle: string; seasonNumber: number; episodes: number[] }
  | { kind: 'unparsed' };

export type MovieAttribution =
  | { kind: 'parsed'; title: string; year: number | null }
  | { kind: 'unparsed' };

export type MusicAttribution =
  | {
      kind: 'parsed';
      artist: string;
      album: string;
      albumYear: number | null;
      /** From a per-disc folder of the download; null when it has none. */
      discNumber: number | null;
      trackNumber: number | null;
      title: string | null;
    }
  | { kind: 'unparsed' };

export type BookAttribution =
  | { kind: 'parsed'; author: string; title: string | null; bookYear: number | null }
  | { kind: 'unparsed' };

/**
 * The album a music grab recorded (#280): the tracked artist and album
 * names its download is placed under. The scope outranks the folder parse
 * — the download directory is never an artist — while the track position
 * and title still come from the filename, the only place they exist.
 */
export interface MusicGrabScope {
  artist: string;
  album: string;
  /** The tracked album's year; null when the row carries none. */
  albumYear: number | null;
}

/** The book a book grab recorded (#280): the same authority rule as the album. */
export interface BookGrabScope {
  author: string;
  title: string;
  /** The tracked book's year; null when the row carries none. */
  bookYear: number | null;
}

/** A per-disc folder inside one album: "CD1", "Disc 2", "disk_03 - Live". */
const DISC_FOLDER_PATTERN = /^(?:cd|disc|disk)[ ._-]*\d{1,2}\b/i;

/**
 * Whether a download's audio files are one album. The sweeps match a
 * release by the names it contains, so a discography can be grabbed for a
 * single album; the grab scope must not name its other albums. Per-disc
 * folders and folders nested in the album (a bonus folder) still count as
 * the same album.
 */
export function isSingleAlbum(torrentPaths: readonly string[]): boolean {
  const albumFolders = new Set(
    torrentPaths.map((path) => {
      const folders = path.split('/').slice(0, -1);
      if (DISC_FOLDER_PATTERN.test(folders[folders.length - 1] ?? '')) {
        folders.pop();
      }
      return folders.map((folder) => `${folder}/`).join('');
    }),
  );
  const outermost = [...albumFolders].filter(
    (folder) =>
      ![...albumFolders].some((other) => other !== folder && folder.startsWith(other)),
  );
  return outermost.length <= 1;
}

/**
 * Whether a download's ebook files are one book, possibly in several
 * formats. Two files of the same format are two books: a collection
 * grabbed for one of them, which the grab scope must not name.
 */
export function isSingleBook(torrentPaths: readonly string[]): boolean {
  const formats = torrentPaths.map((path) => path.slice(path.lastIndexOf('.') + 1).toLowerCase());
  return new Set(formats).size === formats.length;
}

export function attributeTvFile(filePath: string): TvAttribution {
  const seriesTitle = parseSeriesTitle(filePath);
  const numbering = parseEpisodePath(filePath);
  if (seriesTitle === null || numbering.kind === 'unparsed') {
    return { kind: 'unparsed' };
  }
  return {
    kind: 'parsed',
    seriesTitle,
    seasonNumber: numbering.seasonNumber,
    episodes: numbering.episodes,
  };
}

export function attributeMovieFile(filePath: string): MovieAttribution {
  const title = parseMovieTitle(filePath);
  if (title === null) {
    return { kind: 'unparsed' };
  }
  return { kind: 'parsed', title, year: parseMovieYear(filePath) };
}

export function attributeMusicFile(
  filePath: string,
  scope?: MusicGrabScope | null,
  options?: MusicPathOptions,
): MusicAttribution {
  const parsed = parseMusicTrackPath(filePath, options);
  const grabScope = scope ?? null;
  if (grabScope !== null) {
    // The grab's recorded album wins (#280): the download folder carries
    // no authority over the entity the release was grabbed for — and the
    // folder above it is routinely the download directory itself.
    return {
      kind: 'parsed',
      artist: grabScope.artist,
      album: grabScope.album,
      albumYear: grabScope.albumYear ?? parsed.albumYear,
      discNumber: parsed.discNumber,
      trackNumber: parsed.trackNumber,
      title: parsed.title,
    };
  }
  // artist + album place the file; the track number is OPTIONAL here —
  // unlike the import engine (#160), which has server-reported positions,
  // a downloaded file without one still imports (its name renders without
  // it), and genuine duplicates surface as target conflicts, never
  // silently.
  if (parsed.artist === null || parsed.album === null) {
    return { kind: 'unparsed' };
  }
  return {
    kind: 'parsed',
    artist: parsed.artist,
    album: parsed.album,
    albumYear: parsed.albumYear,
    discNumber: parsed.discNumber,
    trackNumber: parsed.trackNumber,
    title: parsed.title,
  };
}

export function attributeBookFile(
  filePath: string,
  scope?: BookGrabScope | null,
): BookAttribution {
  const parsed = parseBookPath(filePath);
  const grabScope = scope ?? null;
  if (grabScope !== null) {
    // The grab's recorded book wins (#280): the tracked author and title
    // name the placement. A flat download folder names nobody, and the
    // directory above the book is the download directory, never an author.
    return {
      kind: 'parsed',
      author: grabScope.author,
      title: grabScope.title,
      bookYear: grabScope.bookYear ?? parsed.bookYear,
    };
  }
  if (parsed.author === null) {
    return { kind: 'unparsed' };
  }
  return {
    kind: 'parsed',
    author: parsed.author,
    title: parsed.title,
    bookYear: parsed.bookYear,
  };
}