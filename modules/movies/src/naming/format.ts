/**
 * Movie filename rendering (issue #37) — pure logic, no I/O. Mirrors the
 * TV episode renderer (#111) with the movie vocabulary from
 * @mediarr/shared (MOVIE_NAMING_PLACEHOLDERS). Formats arrive
 * pre-validated (parseMovieNamingFormat), so an unknown `{...}` token
 * passing through as literal text is a can't-happen, not a feature.
 *
 * Token semantics:
 *   - {movie}: the tracked movie title made filesystem-safe —
 *              characters illegal on common filesystems become spaces,
 *              runs collapse, ends trim.
 *   - {year}:  the release year; movies without one render the empty
 *              string. The year is informational and never guessed —
 *              the default format then shows "()" for those movies,
 *              literal and predictable, like the episode renderer's
 *              missing-title behavior (#111).
 *
 * Substitution is a single pass over the FORMAT: inserted values are
 * never rescanned, so a title containing "{year}" stays literal.
 */

export interface MovieNamingInput {
  title: string;
  year: number | null;
}

// Characters illegal (or awkward) in filenames on Windows, macOS and
// Linux. The control-character range is intentional and flat (no nested
// quantifiers, so no ReDoS surface).
// eslint-disable-next-line no-control-regex -- intentional \x00-\x1f strip: control characters are illegal in filenames on every supported OS
const UNSAFE_TITLE_CHARACTERS = /[\\/:*?"<>|\u0000-\u001f]/g;
const SPACE_RUN = / {2,}/g;

function renderSimpleTitle(title: string): string {
  return title.replaceAll(UNSAFE_TITLE_CHARACTERS, ' ').replace(SPACE_RUN, ' ').trim();
}

function tokenValue(token: string, input: MovieNamingInput): string {
  switch (token) {
    case '{movie}':
      return renderSimpleTitle(input.title);
    case '{year}':
      return input.year === null ? '' : String(input.year);
    default:
      // Pre-validated formats never reach this branch; keep unknown
      // tokens literal rather than guessing.
      return token;
  }
}

export function renderMovieFileName(format: string, input: MovieNamingInput): string {
  let result = '';
  let cursor = 0;
  for (;;) {
    const open = format.indexOf('{', cursor);
    if (open === -1) {
      result += format.slice(cursor);
      break;
    }
    const close = format.indexOf('}', open);
    if (close === -1) {
      // Unpaired brace: literal text to the end.
      result += format.slice(cursor);
      break;
    }
    result += format.slice(cursor, open);
    result += tokenValue(format.slice(open, close + 1), input);
    cursor = close + 1;
  }
  return result;
}