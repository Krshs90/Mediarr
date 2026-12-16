/**
 * Music track filename rendering (issue #41) — pure logic, no I/O.
 * Mirrors the movies renderer (#37) with the music vocabulary from
 * @mediarr/shared (MUSIC_NAMING_PLACEHOLDERS). Formats arrive
 * pre-validated (parseMusicNamingFormat), so an unknown `{...}` token
 * passing through as literal text is a can't-happen, not a feature.
 *
 * Token semantics:
 *   - {artist} / {album} / {title}: the tracked values made
 *     filesystem-safe — characters illegal on common filesystems become
 *     spaces, runs collapse, ends trim. Null values (a track row can lack
 *     a title) render the empty string — never guessed.
 *   - {year}: the album year; albums without one render the empty string.
 *   - {track:00}: the track position, zero-padded to two digits; a null
 *     position renders the empty string (the import engine never writes
 *     one — #160 — but hand-made rows could).
 *
 * Substitution is a single pass over the FORMAT: inserted values are
 * never rescanned, so a title containing "{year}" stays literal.
 */

export interface MusicNamingInput {
  artist: string;
  album: string;
  year: number | null;
  trackNumber: number | null;
  title: string | null;
}

// Characters illegal (or awkward) in filenames on Windows, macOS and
// Linux. The control-character range is intentional and flat (no nested
// quantifiers, so no ReDoS surface).
// eslint-disable-next-line no-control-regex -- intentional \x00-\x1f strip: control characters are illegal in filenames on every supported OS
const UNSAFE_TITLE_CHARACTERS = /[\\/:*?"<>|\u0000-\u001f]/g;
const SPACE_RUN = / {2,}/g;

function renderSimpleTitle(value: string | null): string {
  if (value === null) {
    return '';
  }
  return value.replaceAll(UNSAFE_TITLE_CHARACTERS, ' ').replace(SPACE_RUN, ' ').trim();
}

function tokenValue(token: string, input: MusicNamingInput): string {
  switch (token) {
    case '{artist}':
      return renderSimpleTitle(input.artist);
    case '{album}':
      return renderSimpleTitle(input.album);
    case '{title}':
      return renderSimpleTitle(input.title);
    case '{year}':
      return input.year === null ? '' : String(input.year);
    case '{track:00}':
      return input.trackNumber === null ? '' : String(input.trackNumber).padStart(2, '0');
    default:
      // Pre-validated formats never reach this branch; keep unknown
      // tokens literal rather than guessing.
      return token;
  }
}

export function renderMusicTrackFileName(format: string, input: MusicNamingInput): string {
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