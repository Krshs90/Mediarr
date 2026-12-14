import { describe, expect, it } from 'vitest';
import { MOVIE_NAMING_DEFAULT_FORMAT, MOVIE_NAMING_PLACEHOLDERS } from '@mediarr/shared';
import { renderMovieFileName, type MovieNamingInput } from './format.js';

function input(overrides: Partial<MovieNamingInput> = {}): MovieNamingInput {
  return {
    title: 'The Matrix',
    year: 1999,
    ...overrides,
  };
}

describe('renderMovieFileName — token semantics (issue #37)', () => {
  it('renders the default format', () => {
    expect(renderMovieFileName(MOVIE_NAMING_DEFAULT_FORMAT, input())).toBe('The Matrix (1999)');
  });

  it('sanitizes {movie} for filesystems', () => {
    expect(renderMovieFileName('{movie}', input({ title: 'Fight: "Club"? <yes>' }))).toBe(
      'Fight Club yes',
    );
    expect(renderMovieFileName('{movie}', input({ title: 'a\\b/c:d*e?f"g<h>i|j' }))).toBe(
      'a b c d e f g h i j',
    );
    // Whitespace-only results trim to empty; runs of spaces collapse.
    expect(renderMovieFileName('[{movie}]', input({ title: '  spaced   out  ' }))).toBe(
      '[spaced out]',
    );
  });

  it('renders a missing year as the empty string — never guessed', () => {
    expect(renderMovieFileName('{year}', input({ year: null }))).toBe('');
    // The default format keeps its separators — literal, predictable
    // rendering, like the episode renderer's missing-title behavior.
    expect(renderMovieFileName(MOVIE_NAMING_DEFAULT_FORMAT, input({ year: null }))).toBe(
      'The Matrix ()',
    );
  });

  it('substitutes in a single pass — values are never rescanned', () => {
    expect(renderMovieFileName('{movie} ({year})', input({ title: '{year}', year: null }))).toBe(
      '{year} ()',
    );
  });

  it('leaves unknown and unpaired tokens literal', () => {
    // Paired but unknown: literal including the braces.
    expect(renderMovieFileName('{movie} ({production year}', input())).toBe(
      'The Matrix ({production year}',
    );
    // Unpaired brace: literal text to the end.
    expect(renderMovieFileName('{movie} ({year', input())).toBe('The Matrix ({year');
    expect(renderMovieFileName('{imdb:imdb_id}', input())).toBe('{imdb:imdb_id}');
  });
});

describe('renderMovieFileName — vocabulary coverage', () => {
  it('substitutes every shared placeholder (none passes through)', () => {
    for (const token of MOVIE_NAMING_PLACEHOLDERS) {
      const rendered = renderMovieFileName(token, input());
      expect(rendered, `${token} must not pass through verbatim`).not.toBe(token);
      expect(rendered).not.toBe('');
    }
  });
});