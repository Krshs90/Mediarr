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
  options?: MusicPathOptions,
): MusicAttribution {
  const parsed = parseMusicTrackPath(filePath, options);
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

export function attributeBookFile(filePath: string): BookAttribution {
  const parsed = parseBookPath(filePath);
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