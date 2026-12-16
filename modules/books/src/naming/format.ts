/**
 * Book edition filename rendering (issue #45) — pure logic, no I/O.
 * Mirrors the music renderer (#41) with the book vocabulary from
 * @mediarr/shared (BOOK_NAMING_PLACEHOLDERS). Formats arrive
 * pre-validated (parseBookNamingFormat), so an unknown `{...}` token
 * passing through as literal text is a can't-happen, not a feature.
 *
 * Token semantics:
 *   - {author} / {title}: the tracked values made filesystem-safe —
 *     characters illegal on common filesystems become spaces, runs
 *     collapse, ends trim. The strip includes DEL (0x7f) on top of the
 *     C0 control range: real library titles have carried DEL bytes (#175
 *     live verification), and DEL is illegal in filenames on every
 *     supported OS.
 *   - {year}: the book year; books without one render the empty string.
 *
 * Substitution is a single pass over the FORMAT: inserted values are
 * never rescanned, so a title containing "{year}" stays literal.
 */

export interface BookNamingInput {
  author: string;
  title: string;
  year: number | null;
}

// Characters illegal (or awkward) in filenames on Windows, macOS and
// Linux, plus DEL (\u007f) — see the header note. The control-character
// range is intentional and flat (no nested quantifiers, so no ReDoS
// surface).
// eslint-disable-next-line no-control-regex -- intentional \x00-\x1f + \x7f strip: control and delete characters are illegal in filenames on every supported OS
const UNSAFE_TITLE_CHARACTERS = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
const SPACE_RUN = / {2,}/g;

function renderSimpleTitle(value: string): string {
  return value.replaceAll(UNSAFE_TITLE_CHARACTERS, ' ').replace(SPACE_RUN, ' ').trim();
}

function tokenValue(token: string, input: BookNamingInput): string {
  switch (token) {
    case '{author}':
      return renderSimpleTitle(input.author);
    case '{title}':
      return renderSimpleTitle(input.title);
    case '{year}':
      return input.year === null ? '' : String(input.year);
    default:
      // Pre-validated formats never reach this branch; keep unknown
      // tokens literal rather than guessing.
      return token;
  }
}

export function renderBookEditionFileName(format: string, input: BookNamingInput): string {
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
