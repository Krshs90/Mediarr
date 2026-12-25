import {
  BOOK_NAMING_DEFAULT_FORMAT,
  EPISODE_NAMING_DEFAULT_FORMAT,
  MOVIE_NAMING_DEFAULT_FORMAT,
  MUSIC_NAMING_DEFAULT_FORMAT,
  type RootFolderModule,
} from '@mediarr/shared';
import { renderBookEditionFileName } from '@mediarr/module-books';
import { renderEpisodeFileName } from '@mediarr/module-tv';
import { renderMovieFileName } from '@mediarr/module-movies';
import { renderMusicTrackFileName, type MusicPathOptions } from '@mediarr/module-music';
import {
  attributeBookFile,
  attributeMovieFile,
  attributeMusicFile,
  attributeTvFile,
  type BookGrabScope,
  type MusicGrabScope,
} from './attribution.js';

/**
 * Target layout (#32): where a file found under a download's save path
 * lands inside the module's root folder, following the entity-folder
 * convention the naming previews already show — TV root/{series}/Season NN/,
 * movies root/{title} ({year})/, music root/{artist}/{album} (YYYY)/,
 * books root/{author}/. Filenames render through each module's naming
 * format; metadata placeholders downloads can't carry (episode titles)
 * render empty and trailing separators are trimmed — the real titles
 * arrive with the post-sync import, not at placement time.
 */

// Characters illegal (or awkward) in filenames on Windows, macOS and
// Linux, plus DEL — the same strip the module renderers apply to titles,
// applied here to the DIRECTORY segments and to fallback names.
// eslint-disable-next-line no-control-regex -- intentional \x00-\x1f + \x7f strip: control and delete characters are illegal in filenames on every supported OS
const UNSAFE_SEGMENT_CHARACTERS = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
const SPACE_RUN = / {2,}/g;
const LEADING_SEPARATORS = /^[\s_-]+/;
const TRAILING_SEPARATORS = /[\s_-]+$/;

export interface LayoutTarget {
  /** Absolute target directory; the caller creates it before placing. */
  directory: string;
  /** Full target file name including the lowercased source extension. */
  fileName: string;
}

/** Filesystem-safe segment: illegal characters become spaces, runs collapse, ends trim. */
export function sanitizePathSegment(value: string): string {
  return value
    .replaceAll(UNSAFE_SEGMENT_CHARACTERS, ' ')
    .replace(SPACE_RUN, ' ')
    .trim();
}

export function joinPath(base: string, segment: string): string {
  return `${base.replace(/\/+$/, '')}/${segment}`;
}

/** The lowercased extension of a path, '' when it has none. */
export function extensionOf(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/');
  const name = normalized.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function baseNameOf(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/');
  const name = normalized.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * A directory/file segment that can never come out empty: a parsed
 * attribution always carries identity, but a pathological title (all
 * illegal characters) would otherwise produce a nameless landing spot —
 * the sanitized source base name stands in, and 'untitled' is the
 * can't-happen last resort (media files always carry a base name).
 */
function safeSegment(value: string, filePath: string): string {
  const cleaned = sanitizePathSegment(value);
  if (cleaned !== '') {
    return cleaned;
  }
  const base = sanitizePathSegment(baseNameOf(filePath));
  return base !== '' ? base : 'untitled';
}

/**
 * Finalizes a rendered stem: trailing/leading separators from empty
 * placeholders are trimmed, and a stem that renders empty (a format like
 * "{simple title}" for a titleless download) still needs a landing name —
 * the sanitized source base name stands in. Never a nameless file.
 */
function finalStem(rendered: string, filePath: string): string {
  const trimmed = rendered
    .replace(LEADING_SEPARATORS, '')
    .replace(TRAILING_SEPARATORS, '')
    .trim();
  if (trimmed !== '') {
    return trimmed;
  }
  return safeSegment('', filePath);
}

function withExtension(stem: string, filePath: string): string {
  const extension = extensionOf(filePath);
  return extension === '' ? stem : `${stem}.${extension}`;
}

function padSeason(seasonNumber: number): string {
  return String(seasonNumber).padStart(2, '0');
}

/** Runs up to this long list every episode ("02E03E04"); longer ones render as a range. */
const MAX_LISTED_RUN = 3;

/**
 * The episode list as the renderer's episode text. Short lists join with
 * "-" and render scene-style: [2,3] → "02E03" (#111). A longer run of
 * consecutive episodes becomes "01-E10": listing each one can push the file
 * name past the filesystem's 255-byte limit. The filename parser expands
 * the range again, so a library import still sees every episode.
 */
function episodeText(episodes: number[]): string {
  const runs: number[][] = [];
  for (const episode of episodes) {
    const run = runs.at(-1);
    if (run !== undefined && run.at(-1) === episode - 1) {
      run.push(episode);
    } else {
      runs.push([episode]);
    }
  }
  if (runs.every((run) => run.length <= MAX_LISTED_RUN)) {
    return episodes.join('-');
  }
  const pad = (episode: number | undefined) => String(episode).padStart(2, '0');
  return runs
    .map((run) =>
      run.length > MAX_LISTED_RUN
        ? `${pad(run[0])}-E${pad(run.at(-1))}`
        : run.map(pad).join('E'),
    )
    .join('E');
}

export function renderTvTarget(
  attribution: { seriesTitle: string; seasonNumber: number; episodes: number[] },
  rootPath: string,
  format: string,
  filePath: string,
): LayoutTarget {
  const series = safeSegment(attribution.seriesTitle, filePath);
  const directory = `${joinPath(rootPath, series)}/Season ${padSeason(attribution.seasonNumber)}`;
  const stem = finalStem(
    renderEpisodeFileName(format, {
      seriesTitle: attribution.seriesTitle,
      seasonNumber: attribution.seasonNumber,
      episodeNumber: episodeText(attribution.episodes),
      // Episode titles arrive with the post-sync import — empty at placement.
      title: null,
    }),
    filePath,
  );
  return { directory, fileName: withExtension(stem, filePath) };
}

export function renderMovieTarget(
  attribution: { title: string; year: number | null },
  rootPath: string,
  format: string,
  filePath: string,
): LayoutTarget {
  const title = safeSegment(attribution.title, filePath);
  const folder = attribution.year === null ? title : `${title} (${attribution.year})`;
  const stem = finalStem(
    renderMovieFileName(format, { title: attribution.title, year: attribution.year }),
    filePath,
  );
  return { directory: joinPath(rootPath, folder), fileName: withExtension(stem, filePath) };
}

export function renderMusicTarget(
  attribution: {
    artist: string;
    album: string;
    albumYear: number | null;
    discNumber: number | null;
    trackNumber: number | null;
    title: string | null;
  },
  rootPath: string,
  format: string,
  filePath: string,
): LayoutTarget {
  const artist = safeSegment(attribution.artist, filePath);
  const albumFolder =
    attribution.albumYear === null
      ? attribution.album
      : `${attribution.album} (${attribution.albumYear})`;
  const albumDirectory = `${joinPath(rootPath, artist)}/${safeSegment(albumFolder, filePath)}`;
  // Discs keep a folder each: the naming format has no disc placeholder, so
  // "01 - Intro" of two discs would land on the same name.
  const directory =
    attribution.discNumber === null
      ? albumDirectory
      : `${albumDirectory}/CD${attribution.discNumber}`;
  const stem = finalStem(
    renderMusicTrackFileName(format, {
      artist: attribution.artist,
      album: attribution.album,
      year: attribution.albumYear,
      trackNumber: attribution.trackNumber,
      title: attribution.title,
    }),
    filePath,
  );
  return { directory, fileName: withExtension(stem, filePath) };
}

export function renderBookTarget(
  attribution: { author: string; title: string | null; bookYear: number | null },
  rootPath: string,
  format: string,
  filePath: string,
): LayoutTarget {
  const author = safeSegment(attribution.author, filePath);
  const stem = finalStem(
    renderBookEditionFileName(format, {
      author: attribution.author,
      title: attribution.title ?? '',
      year: attribution.bookYear,
    }),
    filePath,
  );
  return { directory: joinPath(rootPath, author), fileName: withExtension(stem, filePath) };
}

/**
 * What the pipeline knows about a file that its path doesn't say. The
 * scopes (#280) are the album/book names a grab recorded: absent or null =
 * nothing recorded — the folder parse stands alone. The video modules
 * ignore all of it.
 */
export interface PlanContext {
  musicScope?: MusicGrabScope | null;
  bookScope?: BookGrabScope | null;
  /** How to read a music path; the scope outranks the names it yields. */
  musicPath?: MusicPathOptions;
}

/**
 * Plans one file's landing spot: attribution + layout in a single
 * per-module step (the pipeline knows the torrent's module). null means
 * the layout can't attribute the file — the pipeline skips it and counts
 * the skip; nothing is ever guessed.
 */
export function planTarget(
  moduleId: RootFolderModule,
  filePath: string,
  rootPath: string,
  format: string,
  context?: PlanContext,
): LayoutTarget | null {
  switch (moduleId) {
    case 'tv': {
      const attribution = attributeTvFile(filePath);
      return attribution.kind === 'parsed'
        ? renderTvTarget(attribution, rootPath, format, filePath)
        : null;
    }
    case 'movies': {
      const attribution = attributeMovieFile(filePath);
      return attribution.kind === 'parsed'
        ? renderMovieTarget(attribution, rootPath, format, filePath)
        : null;
    }
    case 'music': {
      const attribution = attributeMusicFile(
        filePath,
        context?.musicScope ?? null,
        context?.musicPath,
      );
      return attribution.kind === 'parsed'
        ? renderMusicTarget(attribution, rootPath, format, filePath)
        : null;
    }
    case 'books': {
      const attribution = attributeBookFile(filePath, context?.bookScope ?? null);
      return attribution.kind === 'parsed'
        ? renderBookTarget(attribution, rootPath, format, filePath)
        : null;
    }
  }
}

/**
 * The effective naming format per module: the stored format, or the
 * shared default when nothing was PUT — the same fallback the naming
 * services use (#37/#41/#45/#111). Kept here so the pipeline and its
 * tests share one resolution point.
 */
export function effectiveFormat(
  moduleId: RootFolderModule,
  stored: string | null,
): string {
  switch (moduleId) {
    case 'tv':
      return stored ?? EPISODE_NAMING_DEFAULT_FORMAT;
    case 'movies':
      return stored ?? MOVIE_NAMING_DEFAULT_FORMAT;
    case 'music':
      return stored ?? MUSIC_NAMING_DEFAULT_FORMAT;
    case 'books':
      return stored ?? BOOK_NAMING_DEFAULT_FORMAT;
  }
}