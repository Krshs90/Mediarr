import { describe, expect, it } from 'vitest';
import { parseBookFormat, parseBookPath, parseBookQuality } from './filename.js';

describe('parseBookPath', () => {
  it('splits a two-token "<author> - <title>" filename, keeping the first split canonical', () => {
    // Real library shape (issue #175): every file is "<author> - <title>.<ext>".
    const parsed = parseBookPath(
      '/data/media/books/Rick Riordan/Daughter of the Deep/Rick Riordan - Daughter of the Deep.epub',
    );
    expect(parsed).toEqual({ author: 'Rick Riordan', bookYear: null });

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
    expect(parsed).toEqual({ author: 'Rick Riordan', bookYear: null });
  });

  it('recovers the year from a trailing "(YYYY)" on the book directory', () => {
    const parsed = parseBookPath('/books/Some Author/The Dune (1965)/Some Author - The Dune.epub');
    expect(parsed).toEqual({ author: 'Some Author', bookYear: 1965 });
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
    expect(parsed).toEqual({ author: null, bookYear: null });
  });

  it('reports nulls when nothing is recoverable', () => {
    const parsed = parseBookPath('/just-a-folder/file.epub');
    expect(parsed).toEqual({ author: null, bookYear: null });
  });

  it('handles a bare filename with no directories at all', () => {
    expect(parseBookPath('book.epub')).toEqual({ author: null, bookYear: null });
    expect(parseBookPath('Some Author - A Title.epub')).toEqual({
      author: 'Some Author',
      bookYear: null,
    });
  });

  it('treats backslashes as path separators and ignores leading empties', () => {
    const parsed = parseBookPath('\\books\\Rick Riordan\\The Lost Hero\\Rick Riordan - The Lost Hero.epub');
    expect(parsed.author).toBe('Rick Riordan');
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