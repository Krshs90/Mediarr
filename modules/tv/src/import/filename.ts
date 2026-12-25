/**
 * Episode filename parse rules (issue #87) — pure logic, no I/O.
 *
 * Turns a media-server file path into season/episode numbers for the TV
 * import engine (#88). Runs only as a fallback when the media server does
 * not report numbering itself (walker details, issue #86).
 *
 * Supported patterns (case-insensitive, separators . _ - + and spaces all
 * normalize the same):
 *   - S01E02 / S1E2 / "S01 E02"
 *   - multi-episode: S01E02E03, S01E02-E03, S01E02 03
 *   - 1x02 shorthand
 *   - S00Exx → season 0 (specials)
 *
 * Everything else is reported, never guessed:
 *   - no_season: "Episode 5" without a season token
 *   - ambiguous: conflicting numbering tokens in one filename
 *   - no_numbering: nothing recognizable (quality/release tokens only)
 *
 * Quality token extraction (issue #110) reuses the same normalization
 * pipeline — see parseQuality below.
 */

import { QUALITY_RESOLUTIONS, type TvEpisodeQuality, type TvQuality } from '@mediarr/shared';

export type FilenameParseReason = 'no_season' | 'ambiguous' | 'no_numbering';

export type FilenameParseResult =
  | { kind: 'parsed'; seasonNumber: number; episodes: number[] }
  | { kind: 'unparsed'; reason: FilenameParseReason };

/**
 * SxxExx with optional multi-episode continuations. The continuation
 * captures a flat run of e/whitespace/digit characters (no nested
 * quantifiers — see issue #100); collectEpisodes extracts the episode
 * numbers from it afterwards. The trailing lookahead keeps quality tokens
 * out ("1080p" can't become an episode number). A bare-number continuation
 * like " 720" is indistinguishable from an episode number and parsed as
 * one — documented trade-off.
 */
const SEASON_EPISODE_PATTERN =
  /(?:^|[^0-9a-z])s(\d{1,3})\s*e(\d{1,4})((?:\s*-\s*e?\d{1,4}|[e\s]+\d{1,4})*)(?![0-9a-z])/gi;

const MAX_EPISODE_RANGE_SPAN = 50;

/** 1x02 shorthand; the lookbehind keeps "1080x1920"-style resolutions out. */
const SHORTHAND_PATTERN = /(?<![0-9])(\d{1,3})x(\d{1,3})(?![0-9a-z])/gi;

const EPISODE_WORD_PATTERN = /(?:^|[^0-9a-z])(?:episode|ep)\.?\s*(\d{1,3})/i;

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
  return stripExtension(name).toLowerCase().replaceAll(/[._+-]+/g, ' ').trim();
}

/** Release separators (. _ +) become spaces while keeping hyphens for episode ranges. */
function normalizeForEpisodes(name: string): string {
  return stripExtension(name).toLowerCase().replaceAll(/[._+]+/g, ' ').trim();
}

function collectEpisodes(continuation: string, first: number): number[] {
  const episodes = [first];
  const push = (value: number) => {
    if (!episodes.includes(value)) episodes.push(value);
  };
  for (const match of continuation.matchAll(/(-\s*)?(e)?(\d{1,4})/gi)) {
    const isRange = match[1] !== undefined;
    const hasPrefix = match[2] !== undefined;
    const digits = match[3]!;
    const value = Number(digits);
    if (isRange) {
      const start = episodes[episodes.length - 1]!;
      if (value > start && value - start <= MAX_EPISODE_RANGE_SPAN) {
        for (let ep = start + 1; ep <= value; ep++) push(ep);
      }
      continue;
    }
    // Skip bare 4-digit numbers (such as release years: "S01E05.2024.1080p")
    // unless explicitly prefixed with "e".
    if (!hasPrefix && digits.length >= 4) continue;
    push(value);
  }
  return episodes;
}

export function parseEpisodePath(path: string): FilenameParseResult {
  const text = normalizeForEpisodes(baseName(path));

  const seasonTokens = [...text.matchAll(SEASON_EPISODE_PATTERN)];
  const shorthandTokens = [...text.matchAll(SHORTHAND_PATTERN)];

  if (seasonTokens.length + shorthandTokens.length > 1) {
    return { kind: 'unparsed', reason: 'ambiguous' };
  }

  const seasonToken = seasonTokens[0];
  if (seasonToken) {
    const [, season, episode, continuation = ''] = seasonToken;
    return {
      kind: 'parsed',
      seasonNumber: Number(season),
      episodes: collectEpisodes(continuation, Number(episode)),
    };
  }

  const shorthand = shorthandTokens[0];
  if (shorthand) {
    const [, season, episode] = shorthand;
    return { kind: 'parsed', seasonNumber: Number(season), episodes: [Number(episode)] };
  }

  if (EPISODE_WORD_PATTERN.test(text)) {
    return { kind: 'unparsed', reason: 'no_season' };
  }
  return { kind: 'unparsed', reason: 'no_numbering' };
}

/**
 * Quality token extraction (issue #110) — pure logic on the same
 * normalized text as episode parsing (base name, extension stripped,
 * separators folded, case folded). Maps scene-style resolution/source
 * tags onto the static quality catalog (@mediarr/shared). A quality is
 * returned only when BOTH sides are present; one-sided files stay
 * ungraded (null) and are never guessed.
 *
 * Token matrix:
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
 * same spirit as the bare-number continuation trade-off in #87. More
 * synonyms (4k, further streaming-service tags) can extend the matrix
 * later without changing behavior for names that already match.
 */
// Built from the code-managed catalog constant (#109), never user input —
// keeping it in sync with the catalog is the point of building it.
// eslint-disable-next-line security/detect-non-literal-regexp -- QUALITY_RESOLUTIONS is a static, code-managed constant from @mediarr/shared
const RESOLUTION_PATTERN = new RegExp(`\\b(${QUALITY_RESOLUTIONS.join('|')})\\b`, 'i');

const SOURCE_PATTERNS: ReadonlyArray<readonly [TvQuality['source'], RegExp]> = [
  ['web', /\bweb\s?dl\b|\bweb\s?rip\b|\bweb\b|\bamzn\b/i],
  ['bluray', /\bbluray\b|\bbdrip\b/i],
  ['hdtv', /\bhdtv\b|\bpdtv\b/i],
  ['dvd', /\bdvdrip\b|\bdvd\b/i],
];

function firstResolution(text: string): TvQuality['resolution'] | null {
  const token = RESOLUTION_PATTERN.exec(text)?.[1];
  // The pattern is built from the catalog vocabulary, so a match is
  // always a member; the find keeps the type honest without a cast.
  return QUALITY_RESOLUTIONS.find((value) => value === token) ?? null;
}

function firstSource(text: string): TvQuality['source'] | null {
  let source: TvQuality['source'] | null = null;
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

export function parseQuality(path: string): TvEpisodeQuality | null {
  const text = normalize(baseName(path));
  const resolution = firstResolution(text);
  const source = firstSource(text);
  if (resolution === null || source === null) {
    return null;
  }
  return { resolution, source, gradedFrom: 'filename' };
}

/**
 * Candidate series-title extraction (issue #98) — pure logic, consumed
 * only as an opt-in fallback when the media server reports an episode
 * item without a parent series (loose items) while the
 * `tv.filename-series-attribution` setting is enabled.
 *
 * Takes the text before the first season/episode token — the same
 * patterns parseEpisodePath recognizes, so anything that can't be
 * numbered can't be attributed here either. Original case is preserved
 * so exact-title matching works against tracked series ("Spider-Man"
 * keeps its hyphen); scene-style dots become spaces and quality/release
 * tokens are stripped with the same matrix as parseQuality, so
 * "Abbott.Elementary.1080p.WEBDL.S01E01" yields "Abbott Elementary"
 * instead of a token-polluted title.
 *
 * Returns null when there is no episode token or nothing survives
 * cleanup — the engine then reports `no_series` and never guesses.
 * Tokens outside the #110 matrix (x264, release groups) are not
 * stripped; extending the matrix extends this too. Pixel counts like
 * "1080x1920" ARE stripped — the #87 guardrails keep them out of
 * titles for the same reason they stay out of episode numbers.
 */
export function parseSeriesTitle(path: string): string | null {
  const raw = stripExtension(baseName(path));

  // Cut at the earliest episode token. Both patterns carry the #87
  // digit-boundary guards, so "1080x1920"-style resolutions can't pose
  // as numbering. The global regexes are exec'd once each with an
  // explicit lastIndex reset so parseEpisodePath's matchAll always
  // starts from a clean state.
  let cut = -1;
  for (const pattern of [SEASON_EPISODE_PATTERN, SHORTHAND_PATTERN]) {
    pattern.lastIndex = 0;
    const match = pattern.exec(raw);
    pattern.lastIndex = 0;
    if (match !== null && (cut === -1 || match.index < cut)) {
      cut = match.index;
    }
  }
  if (cut <= 0) {
    return null;
  }

  // Scene separators become spaces (that's how tracked titles are
  // written); hyphens are title characters and survive ("Spider-Man").
  let title = raw.slice(0, cut).replaceAll(/[._+]/g, ' ');
  title = stripQualityTokens(title);
  title = title.replaceAll(/\s+/g, ' ').trim();
  // Leading/trailing separators are layout noise ("Abbott Elementary - "),
  // never part of a title; interior ones are ("Spider-Man").
  title = title.replace(/^[\s_-]+/, '').replace(/[\s_-]+$/, '');
  return title === '' ? null : title;
}

/**
 * Pixel-count resolutions ("1080x1920") are not quality-catalog tokens,
 * but the #87 guardrails keep them out of episode numbers — the same
 * spirit keeps them out of extracted titles (#98). Title-only; the
 * quality matrix above is untouched.
 */
const PIXEL_COUNT_PATTERN = /\b\d{3,4}x\d{3,4}\b/i;

/**
 * Removes quality/release tokens from a candidate title (#98), reusing
 * parseQuality's matrix verbatim so the two can't drift. Detection runs
 * on a copy with release separators folded to spaces — "WEB-DL" folds
 * to "WEB DL" exactly like the quality normalizer — but removals are
 * masked back onto the original text, so interior hyphens survive
 * ("Spider-Man" keeps its hyphen). The advancing window removes every
 * occurrence; matches are never empty, so each loop terminates.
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