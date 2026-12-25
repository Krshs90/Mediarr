/**
 * Book filename/path parse rules (issue #175) — pure logic, no I/O.
 *
 * The books import engine attributes editions from synced media-server
 * book items. The walker reports the item's title and year and the file
 * path, but NOT an author name for book items — so this module recovers
 * the author from the file layout, in the same spirit as the music
 * module's filename rules (#160) and the TV module's (#87/#98):
 * media-server data always wins; the filename and directory structure are
 * the fallback.
 *
 * Supported patterns, in priority order:
 *   - two-token filenames: "<author> - <title>.<ext>" — the lazy split
 *     keeps the FIRST " - " canonical, so a title containing " - "
 *     ("Rick Riordan - Percy Jackson - The Demigod Files") still splits
 *     at the author boundary. The title group is required by the shape
 *     but the engine uses the server-reported title, never this one
 *     (media_items.title is not-null — the server always has one);
 *   - directory structure "<...>/<author>/<book dir> (<year>)/<file>"
 *     for anything the filename doesn't carry. BOTH directory levels are
 *     required — a file sitting directly under a single directory is
 *     never attributed to that folder's name (the music rule).
 *
 * Everything absent is reported as null — the engine turns the holes into
 * static reason codes (no_author). Nothing is ever guessed across fields.
 * Series metadata (Jellyfin seriesTitle/episodeNumber) is deliberately
 * not tracked in v1 — the schema has no series slot (#44).
 */

import { BOOK_QUALITY_FORMATS, type BookFileQuality } from '@mediarr/shared';

export interface BookPathParse {
  author: string | null;
  /** Year from the book directory's trailing "(YYYY)"; null when absent. */
  bookYear: number | null;
  /**
   * Title from the filename (#32 download import): the title group of the
   * two-token "<author> - <title>" shape, falling back to the book
   * directory's name with the year suffix removed. Null when neither
   * carries one — the download import renders the placeholder empty in
   * that case. The import engine never uses this field; it attributes
   * titles from server-reported data (#175).
   */
  title: string | null;
}

/**
 * Extension → format token recorded on book_editions.format — free text
 * recording what the file IS, including tokens outside the graded
 * vocabulary (fb2, azw). The graded slot is separate (#45):
 * parseBookQuality below maps the extension onto the catalog vocabulary.
 * An unknown extension stays null on both — it is never guessed.
 */
const FORMAT_BY_EXTENSION: Record<string, string> = {
  epub: 'epub',
  mobi: 'mobi',
  azw: 'azw',
  azw3: 'azw3',
  pdf: 'pdf',
  fb2: 'fb2',
};

export function parseBookFormat(filePath: string): string | null {
  const segments = splitPath(filePath);
  const fileName = segments[segments.length - 1] ?? '';
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) {
    return null;
  }
  const extension = fileName.slice(dot + 1).toLowerCase();
  // eslint-disable-next-line security/detect-object-injection -- FORMAT_BY_EXTENSION is a static code-managed map; an unknown extension yields undefined and is rejected
  const format = FORMAT_BY_EXTENSION[extension];
  return format === undefined ? null : format;
}

/**
 * Extension → graded quality (issue #45). The graded vocabulary is the
 * user-approved portability-first ranking EPUB > PDF > AZW3 > MOBI
 * (2026-12-16, #45): the open reflowable standard first, the universal
 * fixed-layout PDF second, the modern Kindle AZW3 third, the legacy MOBI
 * last. The `.azw` alias maps to azw3 — Kindle's legacy container is the
 * same generation as azw3, and one graded slot avoids a distinction the
 * catalog can't act on (the music module's aif→aiff precedent, #41).
 * Formats outside the graded vocabulary stay null — never guessed: fb2
 * is a free-text format token the import records but profiles can't rank,
 * and audiobook formats (m4b, …) grade with the audiobook work (M11).
 */
const QUALITY_BY_EXTENSION: Record<string, BookFileQuality> = {
  epub: { format: 'epub', gradedFrom: 'filename' },
  pdf: { format: 'pdf', gradedFrom: 'filename' },
  azw: { format: 'azw3', gradedFrom: 'filename' },
  azw3: { format: 'azw3', gradedFrom: 'filename' },
  mobi: { format: 'mobi', gradedFrom: 'filename' },
};

/**
 * The graded quality of a file path (issue #45) — the last segment's
 * extension, lowercase, mapped onto the catalog vocabulary; null when the
 * extension doesn't parse. Never guessed: an unknown extension is
 * ungraded, and the import never invents a format.
 */
export function parseBookQuality(filePath: string): BookFileQuality | null {
  const segments = splitPath(filePath);
  const fileName = segments[segments.length - 1] ?? '';
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) {
    return null;
  }
  const extension = fileName.slice(dot + 1).toLowerCase();
  // eslint-disable-next-line security/detect-object-injection -- QUALITY_BY_EXTENSION is a static code-managed map; an unknown extension yields undefined and is rejected
  const quality = QUALITY_BY_EXTENSION[extension];
  return quality === undefined ? null : quality;
}

/**
 * Release-title quality grading (#176) — the wanted-book sweep's gate. A
 * release title carries the format as a standalone token ("[EPUB]",
 * "- PDF", "AZW3"); the pattern is built from the code-managed format
 * catalog (#45), never user input, and word boundaries keep format words
 * inside longer words ("EPUBody") from grading. The first token wins —
 * the same deterministic tie-break the file grader uses. The azw→azw3
 * alias the file grader records (the legacy Kindle container is the same
 * generation as azw3) applies here too, so the same content grades the
 * same whether its name came from a file or a release title; the tokens
 * are sorted longest-first so "azw3" always beats the "azw" prefix in the
 * alternation. A title with no format token grades null: the sweep never
 * auto-grabs an ungraded release, and the result carries BOOK_FILE_QUALITY
 * because the sweep grades releases through the same allow-list check
 * files use (the release title IS the downloaded content's name).
 */
const RELEASE_FORMAT_TOKENS = [...BOOK_QUALITY_FORMATS, 'azw'].sort(
  (a, b) => b.length - a.length,
);
// eslint-disable-next-line security/detect-non-literal-regexp -- RELEASE_FORMAT_TOKENS derives from BOOK_QUALITY_FORMATS, a static code-managed catalog constant from @mediarr/shared
const RELEASE_FORMAT_PATTERN = new RegExp(`\\b(${RELEASE_FORMAT_TOKENS.join('|')})\\b`, 'i');

export function parseBookReleaseQuality(releaseTitle: string): BookFileQuality | null {
  const token = RELEASE_FORMAT_PATTERN.exec(releaseTitle)?.[1]?.toLowerCase();
  if (token === undefined) {
    return null;
  }
  const format =
    token === 'azw' ? 'azw3' : (BOOK_QUALITY_FORMATS.find((value) => value === token) ?? null);
  if (format === null) {
    return null;
  }
  return { format, gradedFrom: 'filename' };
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
 * Two-token "<author> - <title>" — the lazy author group keeps the FIRST
 * " - " split canonical. Original case is preserved so exact-name matching
 * works against tracked rows.
 */
const TWO_TOKEN_PATTERN = /^(?<author>.+?) - (?<title>.+)$/;

/** Trailing "(1999)" on a book directory — the 18/19/20 prefix keeps
 *  arbitrary bracketed noise out, mirroring the music/movie year rules. */
const YEAR_SUFFIX_PATTERN = /\s\(((?:18|19|20)\d{2})\)$/;

/** Any trailing "(...)" on a book directory: a year, or an id ("Dune (12)"). */
const PAREN_SUFFIX_PATTERN = /\s\([^()]*\)$/;

export function parseBookPath(path: string): BookPathParse {
  const segments = splitPath(path);
  const fileName = stripExtension(segments[segments.length - 1] ?? '');
  const directories = segments.slice(0, -1);

  let author: string | null = null;
  let bookYear: number | null = null;
  let title: string | null = null;

  const twoToken = TWO_TOKEN_PATTERN.exec(fileName);
  if (twoToken !== null && twoToken.groups !== undefined) {
    author = trimToNull(twoToken.groups.author);
    title = trimToNull(twoToken.groups.title);
  }

  // Directory fallback: "<...>/<author>/<book dir> (<year>)/<file>". The
  // filename wins on whatever it carried; directories fill the holes.
  // BOTH directory levels are required — a file sitting directly under a
  // single directory is never attributed to that folder's name.
  const bookDir = directories.length > 1 ? (directories[directories.length - 1] ?? '') : '';
  const authorDir = directories.length > 1 ? (directories[directories.length - 2] ?? '') : '';
  const authorDirClean = trimToNull(authorDir);
  // Swap "Title - Author" filenames when BOTH folders say so
  // ("Frank Herbert/Dune (12)/Dune - Frank Herbert.epub"). The author folder
  // alone proves nothing: a series folder is named like the title too
  // ("Dune/Dune (1965)/Frank Herbert - Dune.epub"). The folder's spelling of
  // the author wins, because authors are matched by exact name.
  if (
    author !== null &&
    title !== null &&
    authorDirClean !== null &&
    title.toLowerCase() === authorDirClean.toLowerCase() &&
    author.toLowerCase() === bookDir.replace(PAREN_SUFFIX_PATTERN, '').trim().toLowerCase()
  ) {
    title = author;
    author = authorDirClean;
  }
  const yearMatch = YEAR_SUFFIX_PATTERN.exec(bookDir);
  if (yearMatch !== null) {
    bookYear = Number(yearMatch[1]);
  }
  if (author === null) {
    author = authorDirClean;
  }
  // The book directory doubles as the title when the filename carries no
  // two-token shape ("Author/Book Title (2020)/file.epub").
  if (title === null && bookDir !== '') {
    title = trimToNull(bookDir.replace(YEAR_SUFFIX_PATTERN, ''));
  }

  return { author, bookYear, title };
}

function trimToNull(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}