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

export interface BookPathParse {
  author: string | null;
  /** Year from the book directory's trailing "(YYYY)"; null when absent. */
  bookYear: number | null;
}

/**
 * Extension → format token recorded on book_editions.format. Free text
 * until book quality profiles (#45) define the graded vocabulary — the
 * import records what the file IS, never grades it. An unknown extension
 * stays null: it is never guessed into a format.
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

export function parseBookPath(path: string): BookPathParse {
  const segments = splitPath(path);
  const fileName = stripExtension(segments[segments.length - 1] ?? '');
  const directories = segments.slice(0, -1);

  let author: string | null = null;
  let bookYear: number | null = null;

  const twoToken = TWO_TOKEN_PATTERN.exec(fileName);
  if (twoToken !== null && twoToken.groups !== undefined) {
    author = trimToNull(twoToken.groups.author);
  }

  // Directory fallback: "<...>/<author>/<book dir> (<year>)/<file>". The
  // filename wins on whatever it carried; directories fill the holes.
  // BOTH directory levels are required — a file sitting directly under a
  // single directory is never attributed to that folder's name.
  const bookDir = directories.length > 1 ? (directories[directories.length - 1] ?? '') : '';
  const authorDir = directories.length > 1 ? (directories[directories.length - 2] ?? '') : '';
  const yearMatch = YEAR_SUFFIX_PATTERN.exec(bookDir);
  if (yearMatch !== null) {
    bookYear = Number(yearMatch[1]);
  }
  if (author === null) {
    author = trimToNull(authorDir);
  }

  return { author, bookYear };
}

function trimToNull(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}