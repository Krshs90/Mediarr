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

function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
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
 * out. The first match wins — a deterministic tie-break.
 *
 * The year is informational (naming and title-ambiguity tie-breaks),
 * never identity: a movie whose title is a year ("2012") simply carries
 * 2012 in the year column.
 */
const YEAR_PATTERN = /(?<![\da-z])((?:18|19|20)\d{2})(?![\da-z])/;

export function parseMovieYear(path: string): number | null {
  const match = YEAR_PATTERN.exec(normalize(baseName(path)));
  return match?.[1] === undefined ? null : Number(match[1]);
}