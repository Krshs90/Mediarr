import { describe, expect, it } from 'vitest';
import { MUSIC_NAMING_DEFAULT_FORMAT, MUSIC_NAMING_PLACEHOLDERS } from '@mediarr/shared';
import { renderMusicTrackFileName, type MusicNamingInput } from './format.js';

function input(overrides: Partial<MusicNamingInput> = {}): MusicNamingInput {
  return {
    artist: 'The Beatles',
    album: 'Please Please Me',
    year: 1963,
    trackNumber: 1,
    title: 'Love Me Do',
    ...overrides,
  };
}

describe('renderMusicTrackFileName — token semantics (issue #41)', () => {
  it('renders the default format', () => {
    expect(renderMusicTrackFileName(MUSIC_NAMING_DEFAULT_FORMAT, input())).toBe(
      'The Beatles - Please Please Me - 01 - Love Me Do',
    );
  });

  it('sanitizes {artist}, {album} and {title} for filesystems', () => {
    expect(renderMusicTrackFileName('{artist}', input({ artist: 'AC/DC' }))).toBe('AC DC');
    expect(renderMusicTrackFileName('{album}', input({ album: 'a\\b/c:d*e?f"g<h>i|j' }))).toBe(
      'a b c d e f g h i j',
    );
    expect(renderMusicTrackFileName('[{title}]', input({ title: '  spaced   out  ' }))).toBe(
      '[spaced out]',
    );
    // A null title (the schema allows it) renders empty — never guessed.
    expect(renderMusicTrackFileName('[{title}]', input({ title: null }))).toBe('[]');
  });

  it('zero-pads {track:00} and renders a missing position as empty', () => {
    expect(renderMusicTrackFileName('{track:00}', input({ trackNumber: 7 }))).toBe('07');
    expect(renderMusicTrackFileName('{track:00}', input({ trackNumber: 12 }))).toBe('12');
    expect(renderMusicTrackFileName('{track:00}', input({ trackNumber: null }))).toBe('');
  });

  it('renders a missing year as the empty string — never guessed', () => {
    expect(renderMusicTrackFileName('{year}', input({ year: null }))).toBe('');
    // The default format keeps its separators — literal, predictable
    // rendering, like the other modules' missing-value behavior.
    expect(renderMusicTrackFileName('{artist} ({year})', input({ year: null }))).toBe(
      'The Beatles ()',
    );
  });

  it('substitutes in a single pass — values are never rescanned', () => {
    expect(renderMusicTrackFileName('{title} ({year})', input({ title: '{year}', year: null }))).toBe(
      '{year} ()',
    );
  });

  it('leaves unknown and unpaired tokens literal', () => {
    // Paired but unknown: literal including the braces.
    expect(renderMusicTrackFileName('{artist} ({production year}', input())).toBe(
      'The Beatles ({production year}',
    );
    // Unpaired brace: literal text to the end.
    expect(renderMusicTrackFileName('{artist} ({year', input())).toBe('The Beatles ({year');
    expect(renderMusicTrackFileName('{isrc}', input())).toBe('{isrc}');
  });
});

describe('renderMusicTrackFileName — vocabulary coverage', () => {
  it('substitutes every shared placeholder (none passes through)', () => {
    for (const token of MUSIC_NAMING_PLACEHOLDERS) {
      const rendered = renderMusicTrackFileName(token, input());
      expect(rendered, `${token} must not pass through verbatim`).not.toBe(token);
      expect(rendered).not.toBe('');
    }
  });
});