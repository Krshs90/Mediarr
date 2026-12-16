import { describe, expect, it } from 'vitest';
import { BOOK_NAMING_DEFAULT_FORMAT, BOOK_NAMING_PLACEHOLDERS } from '@mediarr/shared';
import { renderBookEditionFileName, type BookNamingInput } from './format.js';

function input(overrides: Partial<BookNamingInput> = {}): BookNamingInput {
  return {
    author: 'Andy Weir',
    title: 'The Martian',
    year: 2011,
    ...overrides,
  };
}

describe('renderBookEditionFileName — token semantics (issue #45)', () => {
  it('renders the default format', () => {
    expect(renderBookEditionFileName(BOOK_NAMING_DEFAULT_FORMAT, input())).toBe(
      'Andy Weir - The Martian',
    );
  });

  it('sanitizes {author} and {title} for filesystems', () => {
    expect(renderBookEditionFileName('{author}', input({ author: 'AC/DC' }))).toBe('AC DC');
    expect(renderBookEditionFileName('{title}', input({ title: 'a\\b/c:d*e?f"g<h>i|j' }))).toBe(
      'a b c d e f g h i j',
    );
    expect(renderBookEditionFileName('[{title}]', input({ title: '  spaced   out  ' }))).toBe(
      '[spaced out]',
    );
  });

  it('strips DEL and other control characters — live book titles carry them (#175)', () => {
    // The test stack's live library carried a DEL byte inside a real
    // title — where an apostrophe belongs ("The Tyrant's Tomb"). DEL is
    // illegal in filenames on every supported OS, so the renderer
    // replaces it with a space like every other unsafe character; the
    // byte itself is never guessed into an apostrophe.
    expect(renderBookEditionFileName('{title}', input({ title: 'The Tyrant\u007Fs Tomb' }))).toBe(
      'The Tyrant s Tomb',
    );
    expect(renderBookEditionFileName('{title}', input({ title: 'a\u0000b\u001fc' }))).toBe('a b c');
  });

  it('renders a missing year as the empty string — never guessed', () => {
    expect(renderBookEditionFileName('{year}', input({ year: null }))).toBe('');
    // The format keeps its separators — literal, predictable rendering,
    // like the other modules' missing-value behavior.
    expect(renderBookEditionFileName('{author} ({year})', input({ year: null }))).toBe(
      'Andy Weir ()',
    );
  });

  it('substitutes in a single pass — values are never rescanned', () => {
    expect(renderBookEditionFileName('{title} ({year})', input({ title: '{year}', year: null }))).toBe(
      '{year} ()',
    );
  });

  it('leaves unknown and unpaired tokens literal', () => {
    // Paired but unknown: literal including the braces.
    expect(renderBookEditionFileName('{author} ({publication year}', input())).toBe(
      'Andy Weir ({publication year}',
    );
    // Unpaired brace: literal text to the end.
    expect(renderBookEditionFileName('{author} ({year', input())).toBe('Andy Weir ({year');
    expect(renderBookEditionFileName('{isbn}', input())).toBe('{isbn}');
  });
});

describe('renderBookEditionFileName — vocabulary coverage', () => {
  it('substitutes every shared placeholder (none passes through)', () => {
    for (const token of BOOK_NAMING_PLACEHOLDERS) {
      const rendered = renderBookEditionFileName(token, input());
      expect(rendered, `${token} must not pass through verbatim`).not.toBe(token);
      expect(rendered).not.toBe('');
    }
  });
});
