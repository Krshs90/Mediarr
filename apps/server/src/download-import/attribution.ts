import { parseEpisodePath, parseSeriesTitle } from '@mediarr/module-tv';
import { parseMovieTitle, parseMovieYear } from '@mediarr/module-movies';
import { parseMusicTrackPath } from '@mediarr/module-music';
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
): MusicAttribution {
  const parsed = parseMusicTrackPath(filePath);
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