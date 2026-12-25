/**
 * Movie filename parse rules (issue #144) — pure logic, no I/O.
 *
 * Two extractions for the movie import engine, both running on the same
 * normalization pipeline as the TV module's rules (base name, extension
 * stripped, release separators folded, case folded):
 *
 *   - parseMovieYear: the release year from "(1999)"-style or scene-style
 *     tokens. Used to backfill a movie's year when the media server
 *     reports none — informational, never identity.
 *   - parseMovieQuality: the resolution/source token matrix (same matrix
 *     as the TV module's #110 rules; the modules are self-contained
 *     workspaces, so the matrix is duplicated deliberately). A quality is
 *     returned only when BOTH sides are present; one-sided files stay
 *     ungraded (null) and are never guessed.
 *
 * Token matrix (quality):
 *   - resolution: the exact catalog vocabulary (2160p, 1080p, 720p,
 *     576p, 480p). Pixel counts like "1080x1920" never match.
 *   - web: WEB, WEBDL, WEBRIP (separators fold, so "WEB-DL" normalizes
 *     to "web dl"), AMZN
 *   - bluray: BLURAY, BDRIP
 *   - hdtv: HDTV, PDTV
 *   - dvd: DVD, DVDRIP
 *
 * When the same kind of token appears more than once, the first
 * occurrence in the filename wins — a deterministic tie-break in the
 * same spirit as the TV filename rules.
 */

import {
  QUALITY_RESOLUTIONS,
  type MovieFileQuality,
} from '@mediarr/shared';

function baseName(path: string): string {
  const normalized = path.replaceAll('\\', '/');
  const segments = normalized.split('/');
  return segments[segments.length - 1] ?? '';
}

/**
 * Only these are cut off as an extension: a release name has none, and its
 * last dot may sit anywhere ("Mr. Robot S01E05 …", #286).
 */
const MEDIA_EXTENSIONS: ReadonlySet<string> = new Set([
  'mkv', 'mp4', 'avi', 'm4v', 'mov', 'wmv', 'flv', 'webm',
  'ogv', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', 'vob', 'iso',
  'divx', 'asf', 'rmvb', '3gp',
]);

function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return name;
  const ext = name.slice(dot + 1).toLowerCase();
  return MEDIA_EXTENSIONS.has(ext) ? name.slice(0, dot) : name;
}

/** Release separators (. _ - +) all become single spaces; case folds. */
function normalize(name: string): string {
  return stripExtension(baseName(name)).toLowerCase().replaceAll(/[._+-]+/g, ' ').trim();
}

// Built from the code-managed catalog constant (#109), never user input —
// keeping it in sync with the catalog is the point of building it.
// eslint-disable-next-line security/detect-non-literal-regexp -- QUALITY_RESOLUTIONS is a static, code-managed constant from @mediarr/shared
const RESOLUTION_PATTERN = new RegExp(`\\b(${QUALITY_RESOLUTIONS.join('|')})\\b`, 'i');

const SOURCE_PATTERNS: ReadonlyArray<readonly [MovieFileQuality['source'], RegExp]> = [
  ['web', /\bweb\s?dl\b|\bweb\s?rip\b|\bweb\b|\bamzn\b/i],
  ['bluray', /\bbluray\b|\bbdrip\b/i],
  ['hdtv', /\bhdtv\b|\bpdtv\b/i],
  ['dvd', /\bdvdrip\b|\bdvd\b/i],
];

function firstResolution(text: string): MovieFileQuality['resolution'] | null {
  const token = RESOLUTION_PATTERN.exec(text)?.[1];
  // The pattern is built from the catalog vocabulary, so a match is
  // always a member; the find keeps the type honest without a cast.
  return QUALITY_RESOLUTIONS.find((value) => value === token) ?? null;
}

function firstSource(text: string): MovieFileQuality['source'] | null {
  let source: MovieFileQuality['source'] | null = null;
  let bestIndex = -1;
  for (const [candidate, pattern] of SOURCE_PATTERNS) {
    // Non-global regexes: exec always scans from the start, so this is
    // the first occurrence of that source. Strict < keeps the earlier
    // category on ties.
    const match = pattern.exec(text);
    if (match !== null && (bestIndex === -1 || match.index < bestIndex)) {
      source = candidate;
      bestIndex = match.index;
    }
  }
  return source;
}

export function parseMovieQuality(path: string): MovieFileQuality | null {
  const text = normalize(baseName(path));
  const resolution = firstResolution(text);
  const source = firstSource(text);
  if (resolution === null || source === null) {
    return null;
  }
  return { resolution, source, gradedFrom: 'filename' };
}

/**
 * Release-year extraction (#144): a 4-digit year in the 1800–2099 range
 * with digit/letter boundaries on both sides — "The Matrix (1999)" and
 * "The.Matrix.1999.1080p" both yield 1999, while quality tokens ("1080p",
 * "2160p") and pixel counts ("1920x1080") never do: the 18/19/20 prefix
 * keeps resolutions out, and the lookahead keeps "1080x1920"-style digits
 * out. findReleaseYear settles names that carry several years.
 *
 * The year is informational (naming and title-ambiguity tie-breaks),
 * never identity: a movie whose title is a year ("2012") simply carries
 * 2012 in the year column.
 */
const YEAR_PATTERN = /(?<![\da-z])((?:18|19|20)\d{2})(?![\da-z])/gi;

/** A year alone in parentheses — "The Matrix (1999)" — is explicit. */
const PARENTHESIZED_YEAR_PATTERN = /\(((?:18|19|20)\d{2})\)/;

/**
 * What may sit between a year in the title and the release year. No hyphen
 * ("1989-1994" is a range) and no closing parenthesis.
 */
const ADJACENT_YEARS_SEPARATOR = /^[\s._+([]+$/;

/** Words that make the year in front of them a reissue's, not the movie's. */
const REISSUE_PATTERN = /^[\s._-]*(?:remaster|restored|restoration|reissue|re-?release)/i;

/**
 * Finds the release-year token in a raw base name (separators intact — they
 * carry the meaning here). A parenthesized year wins. Otherwise the first
 * year does, unless another year follows directly ("Blade.Runner.2049.2017"):
 * then the earlier one belongs to the title and the last of the run is the
 * release year.
 */
function findReleaseYear(text: string): { year: number; index: number } | null {
  const explicit = PARENTHESIZED_YEAR_PATTERN.exec(text);
  if (explicit !== null) {
    return { year: Number(explicit[1]), index: explicit.index + 1 };
  }
  let chosen: { year: number; index: number } | null = null;
  let end = 0;
  for (const match of text.matchAll(YEAR_PATTERN)) {
    const nextEnd = match.index + match[0].length;
    if (
      chosen !== null &&
      (!ADJACENT_YEARS_SEPARATOR.test(text.slice(end, match.index)) ||
        REISSUE_PATTERN.test(text.slice(nextEnd)))
    ) {
      break;
    }
    chosen = { year: Number(match[1]), index: match.index };
    end = nextEnd;
  }
  return chosen;
}

export function parseMovieYear(path: string): number | null {
  return findReleaseYear(stripExtension(baseName(path)))?.year ?? null;
}

/**
 * Pixel-count resolutions ("1080x1920") are not quality-catalog tokens,
 * but the #87 guardrails that keep them out of episode numbers keep them
 * out of titles for the same reason. Title-only; the quality matrix above
 * is untouched.
 */
const PIXEL_COUNT_PATTERN = /\b\d{3,4}x\d{3,4}\b/i;

/**
 * Removes quality/release tokens from a candidate title, reusing
 * parseMovieQuality's matrix verbatim so the two can't drift — the TV
 * module's #98 title-cleanup approach (the modules are self-contained
 * workspaces, so the matrix is duplicated deliberately). Detection runs
 * on a copy with release separators folded to spaces — "WEB-DL" folds to
 * "WEB DL" exactly like the quality normalizer — but removals are masked
 * back onto the original text, so interior hyphens survive. The advancing
 * window removes every occurrence; matches are never empty, so each loop
 * terminates.
 */
function stripQualityTokens(text: string): string {
  const folded = text.replaceAll(/[-_+]/g, ' ');
  const removed = new Set<number>();
  const patterns: RegExp[] = [
    RESOLUTION_PATTERN,
    ...SOURCE_PATTERNS.map(([, pattern]) => pattern),
    PIXEL_COUNT_PATTERN,
  ];
  for (const pattern of patterns) {
    let from = 0;
    for (;;) {
      const match = pattern.exec(folded.slice(from));
      if (match === null) {
        break;
      }
      const start = from + match.index;
      for (let i = start; i < start + match[0].length; i++) {
        removed.add(i);
      }
      from = start + match[0].length;
    }
  }
  return text
    .split('')
    .filter((_, index) => !removed.has(index))
    .join('');
}

/**
 * Release-name title extraction (#32 download import) — the movies-module
 * counterpart of the TV module's parseSeriesTitle (#98): base name,
 * extension stripped, cut at the release-year token, quality/release
 * tokens removed, separators folded. Original case is preserved so
 * exact-title matching works against tracked rows.
 *
 * Without a year to cut at, the name is cut at its resolution instead, so
 * the codec and group behind it don't end up in the title (#286).
 *
 * The year token is cut only when it is not at position 0 — a title that
 * IS a year ("2012") keeps the whole name, mirroring parseMovieYear's
 * documented behavior. Returns null when nothing survives cleanup — the
 * download import reports the file unparseable and never guesses. Tokens
 * outside the matrix (x264, release groups) are not stripped; extending
 * the matrix extends this too. Pixel counts like "1080x1920" ARE
 * stripped — the #87 guardrails keep them out of titles for the same
 * reason they stay out of year tokens.
 */
export function parseMovieTitle(path: string): string | null {
  const raw = stripExtension(baseName(path));

  // Cut at the release-year token; the digit/letter boundary guards keep
  // quality tokens and pixel counts from posing as years, and a year inside
  // the title ("Blade.Runner.2049.2017") stays in it. A match at position 0
  // is the title itself and is never cut.
  const yearMatch = findReleaseYear(raw);
  // Separators fold one to one, so the index holds for the raw name too.
  const cut =
    yearMatch !== null && yearMatch.index > 0
      ? yearMatch.index
      : (RESOLUTION_PATTERN.exec(raw.replaceAll(/[._+-]/g, ' '))?.index ?? 0);
  const head = cut > 0 ? raw.slice(0, cut) : raw;

  // Scene separators become spaces (that's how tracked titles are
  // written); hyphens are title characters and survive ("Spider-Man").
  let title = head.replaceAll(/[._+]/g, ' ');
  title = stripQualityTokens(title);
  title = title.replaceAll(/\s+/g, ' ').trim();
  // Leading/trailing separators are layout noise, never part of a title;
  // interior ones are ("Spider-Man"). The paren set matters: cutting
  // "The Matrix (1999)" at the year leaves "The Matrix (" behind.
  title = title.replace(/^[\s_()-]+/, '').replace(/[\s_()-]+$/, '');
  return title === '' ? null : title;
}