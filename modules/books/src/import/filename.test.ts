import { describe, expect, it } from 'vitest';
import {
  parseBookFormat,
  parseBookPath,
  parseBookQuality,
  parseBookReleaseQuality,
} from './filename.js';

describe('parseBookPath', () => {
  it('splits a two-token "<author> - <title>" filename, keeping the first split canonical', () => {
    // Real library shape (issue #175): every file is "<author> - <title>.<ext>".
    const parsed = parseBookPath(
      '/data/media/books/Rick Riordan/Daughter of the Deep/Rick Riordan - Daughter of the Deep.epub',
    );
    expect(parsed).toEqual({
      author: 'Rick Riordan',
      bookYear: null,
      title: 'Daughter of the Deep',
    });

    // A title containing " - " still splits at the AUTHOR boundary (lazy).
    const multi = parseBookPath(
      '/data/media/books/Rick Riordan/Percy Jackson - The Demigod Files/Rick Riordan - Percy Jackson - The Demigod Files.mobi',
    );
    expect(multi.author).toBe('Rick Riordan');
  });

  it('preserves original case for exact-name matching', () => {
    const parsed = parseBookPath(
      "/books/jane allcrafter/The Handmaid's Tale/jane allcrafter - The Handmaid's Tale.epub",
    );
    expect(parsed.author).toBe('jane allcrafter');
  });

  it('falls back to the author directory when the filename carries no dash', () => {
    const parsed = parseBookPath(
      '/data/media/books/Rick Riordan/The Lost Hero/The Lost Hero.epub',
    );
    expect(parsed).toEqual({
      author: 'Rick Riordan',
      bookYear: null,
      title: 'The Lost Hero',
    });
  });

  it('recovers the year from a trailing "(YYYY)" on the book directory', () => {
    const parsed = parseBookPath('/books/Some Author/The Dune (1965)/Some Author - The Dune.epub');
    expect(parsed).toEqual({ author: 'Some Author', bookYear: 1965, title: 'The Dune' });
  });

  it('ignores bracketed noise that is not a 18xx-20xx year suffix', () => {
    const parsed = parseBookPath('/books/Some Author/The Dune (special edition)/file.epub');
    expect(parsed.bookYear).toBeNull();
    const odd = parseBookPath('/books/Some Author/The Dune (1799)/file.epub');
    expect(odd.bookYear).toBeNull();
  });

  it('requires BOTH directory levels — a lone directory is never the author', () => {
    // One directory level: the file's own folder is never the author.
    const parsed = parseBookPath('/books/loose-file.epub');
    expect(parsed).toEqual({ author: null, bookYear: null, title: null });
  });

  it('reports nulls when nothing is recoverable', () => {
    const parsed = parseBookPath('/just-a-folder/file.epub');
    expect(parsed).toEqual({ author: null, bookYear: null, title: null });
  });

  it('handles a bare filename with no directories at all', () => {
    expect(parseBookPath('book.epub')).toEqual({ author: null, bookYear: null, title: null });
    expect(parseBookPath('Some Author - A Title.epub')).toEqual({
      author: 'Some Author',
      bookYear: null,
      title: 'A Title',
    });
  });

  it('treats backslashes as path separators and ignores leading empties', () => {
    const parsed = parseBookPath('\\books\\Rick Riordan\\The Lost Hero\\Rick Riordan - The Lost Hero.epub');
    expect(parsed.author).toBe('Rick Riordan');
  });

  it('swaps Title - Author filenames when the author folder matches the second token (#300)', () => {
    expect(parseBookPath('/books/Frank Herbert/Dune (12)/Dune - Frank Herbert.epub')).toEqual({
      author: 'Frank Herbert',
      bookYear: null,
      title: 'Dune',
    });
  });

  it.each([
    '/books/Dune/Dune (1965)/Frank Herbert - Dune.epub',
    '/books/Dune/EPUB/Frank Herbert - Dune.epub',
  ])('keeps "Author - Title" when a folder above is named like the title: %s', (path) => {
    expect(parseBookPath(path)).toMatchObject({ author: 'Frank Herbert', title: 'Dune' });
  });

  it('spells a swapped author like the author folder', () => {
    expect(
      parseBookPath('/books/Frank Herbert/Dune (1965)/dune - FRANK HERBERT.epub'),
    ).toEqual({ author: 'Frank Herbert', bookYear: 1965, title: 'dune' });
  });

  it('does not choke on control characters inside the title segment', () => {
    // Real library data: one item's title carries a DEL byte where an
    // apostrophe belongs ("The Tyrant\x7Fs Tomb") — parsing is byte-safe.
    const parsed = parseBookPath(
      `/data/media/books/Rick Riordan/The Tyrant\u007Fs Tomb/Rick Riordan - The Tyrant\u007Fs Tomb.epub`,
    );
    expect(parsed.author).toBe('Rick Riordan');
  });
});

describe('parseBookPath — title extraction (#32 download import)', () => {
  it('takes the title from the two-token filename shape', () => {
    expect(parseBookPath('Rick Riordan - The Lost Hero.epub').title).toBe('The Lost Hero');
    // A title containing " - " keeps everything after the FIRST split.
    expect(
      parseBookPath('Rick Riordan - Percy Jackson - The Demigod Files.mobi').title,
    ).toBe('Percy Jackson - The Demigod Files');
  });

  it('falls back to the book directory with the year suffix removed', () => {
    const parsed = parseBookPath('/books/Some Author/The Dune (1965)/file.epub');
    expect(parsed.title).toBe('The Dune');
    expect(parsed.bookYear).toBe(1965);
    const noYear = parseBookPath('/books/Some Author/Dune/file.epub');
    expect(noYear.title).toBe('Dune');
  });

  it('prefers the filename title over the directory', () => {
    const parsed = parseBookPath('/books/Author/Wrong Dir (2001)/Author - The Right Title.epub');
    expect(parsed.title).toBe('The Right Title');
  });

  it('reports null when neither the filename nor the directory carries a title', () => {
    expect(parseBookPath('/books/file.epub').title).toBeNull();
    expect(parseBookPath('file.epub').title).toBeNull();
  });
});

describe('parseBookFormat', () => {
  it('maps known ebook extensions to format tokens', () => {
    expect(parseBookFormat('/books/a/file.epub')).toBe('epub');
    expect(parseBookFormat('/books/a/file.mobi')).toBe('mobi');
    expect(parseBookFormat('/books/a/file.azw')).toBe('azw');
    expect(parseBookFormat('/books/a/file.azw3')).toBe('azw3');
    expect(parseBookFormat('/books/a/file.pdf')).toBe('pdf');
    expect(parseBookFormat('/books/a/file.fb2')).toBe('fb2');
  });

  it('lowercases the extension before mapping', () => {
    expect(parseBookFormat('/books/a/file.EPUB')).toBe('epub');
    expect(parseBookFormat('/books/a/file.MoBi')).toBe('mobi');
  });

  it('never guesses: unknown, missing or dot-only extensions stay null', () => {
    expect(parseBookFormat('/books/a/file.docx')).toBeNull();
    expect(parseBookFormat('/books/a/file')).toBeNull();
    expect(parseBookFormat('/books/a/.epub')).toBeNull();
  });
});

describe('parseBookQuality', () => {
  it('maps known extensions onto the graded catalog vocabulary (#45)', () => {
    expect(parseBookQuality('/books/a/file.epub')).toEqual({
      format: 'epub',
      gradedFrom: 'filename',
    });
    expect(parseBookQuality('/books/a/file.pdf')).toEqual({
      format: 'pdf',
      gradedFrom: 'filename',
    });
    expect(parseBookQuality('/books/a/file.azw3')).toEqual({
      format: 'azw3',
      gradedFrom: 'filename',
    });
    expect(parseBookQuality('/books/a/file.mobi')).toEqual({
      format: 'mobi',
      gradedFrom: 'filename',
    });
  });

  it('maps the legacy .azw alias to azw3 — one graded Kindle generation', () => {
    expect(parseBookQuality('/books/a/file.azw')).toEqual({
      format: 'azw3',
      gradedFrom: 'filename',
    });
  });

  it('lowercases the extension before mapping', () => {
    expect(parseBookQuality('/books/a/file.EPUB')).toEqual({
      format: 'epub',
      gradedFrom: 'filename',
    });
  });

  it('never guesses: out-of-vocabulary, unknown and missing extensions stay null', () => {
    // fb2 records a format token at import but sits outside the graded
    // vocabulary — profiles can't rank it, so it never grades (#45).
    expect(parseBookQuality('/books/a/file.fb2')).toBeNull();
    expect(parseBookQuality('/books/a/file.docx')).toBeNull();
    expect(parseBookQuality('/books/a/file')).toBeNull();
    expect(parseBookQuality('/books/a/.epub')).toBeNull();
  });
});

describe('parseBookReleaseQuality (#176 wanted-sweep gate)', () => {
  it('grades the graded vocabulary tokens in release titles', () => {
    expect(parseBookReleaseQuality('Andy Weir - The Martian (2011) [EPUB]')).toEqual({
      format: 'epub',
      gradedFrom: 'filename',
    });
    expect(parseBookReleaseQuality('Dune - Herbert [PDF]')).toEqual({
      format: 'pdf',
      gradedFrom: 'filename',
    });
    expect(parseBookReleaseQuality('Some.Book.AZW3.Release')).toEqual({
      format: 'azw3',
      gradedFrom: 'filename',
    });
    expect(parseBookReleaseQuality('Foundation [MOBI]')).toEqual({
      format: 'mobi',
      gradedFrom: 'filename',
    });
  });

  it('maps the legacy azw alias to azw3 — the file grader grades the same content the same way', () => {
    expect(parseBookReleaseQuality('Book Name AZW')).toEqual({
      format: 'azw3',
      gradedFrom: 'filename',
    });
  });

  it('is case-insensitive', () => {
    expect(parseBookReleaseQuality('book [epub]')).toEqual({
      format: 'epub',
      gradedFrom: 'filename',
    });
    expect(parseBookReleaseQuality('book Pdf')).toEqual({
      format: 'pdf',
      gradedFrom: 'filename',
    });
  });

  it('lets the first token win', () => {
    // A title carrying two format tokens grades the first one — the same
    // deterministic tie-break the file grader uses.
    expect(parseBookReleaseQuality('Book [EPUB] [MOBI]')).toEqual({
      format: 'epub',
      gradedFrom: 'filename',
    });
  });

  it('never matches inside longer words — word boundaries hold', () => {
    expect(parseBookReleaseQuality('EPUBody Press Annual')).toBeNull();
    expect(parseBookReleaseQuality('The PDFiles')).toBeNull();
  });

  it('never guesses: no token, out-of-vocabulary and audiobook formats stay null', () => {
    expect(parseBookReleaseQuality('Andy Weir - The Martian (2011)')).toBeNull();
    // fb2 records at import but sits outside the graded vocabulary (#45).
    expect(parseBookReleaseQuality('Book [FB2]')).toBeNull();
    expect(parseBookReleaseQuality('Book [DOCX]')).toBeNull();
    // Audiobook formats grade with the audiobook work (M11) — never here.
    expect(parseBookReleaseQuality('Book [M4B]')).toBeNull();
  });

  it('grades a year-bearing title — the year token is no obstacle', () => {
    expect(
      parseBookReleaseQuality('Andy Weir - The Martian (2011) 10th Anniversary [EPUB]'),
    ).toEqual({
      format: 'epub',
      gradedFrom: 'filename',
    });
  });
});