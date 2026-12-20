import { describe, expect, it } from 'vitest';
import { ApiError } from '../lib/api';
import {
  authorPhotoUrl,
  bookFormatLabel,
  bookManagementErrorText,
  bookQualityBadgeText,
  wantedEditionLabel,
} from './book-helpers';

describe('bookQualityBadgeText', () => {
  it('renders the format label, uppercased', () => {
    expect(bookQualityBadgeText({ format: 'epub', gradedFrom: 'filename' })).toBe('EPUB');
    expect(bookQualityBadgeText({ format: 'pdf', gradedFrom: 'filename' })).toBe('PDF');
  });

  it('renders no badge for ungraded rows', () => {
    expect(bookQualityBadgeText(null)).toBeNull();
  });
});

describe('bookFormatLabel', () => {
  it('uppercases the catalog format', () => {
    expect(bookFormatLabel('mobi')).toBe('MOBI');
  });
});

describe('wantedEditionLabel', () => {
  it('prefers the ISBN-13 identifier', () => {
    expect(
      wantedEditionLabel({ isbn13: '9780345418265', isbn10: '034541826X', format: 'epub' }),
    ).toBe('9780345418265');
  });

  it('falls back to the ISBN-10 then the raw format token', () => {
    expect(wantedEditionLabel({ isbn13: null, isbn10: '034541826X', format: 'epub' })).toBe(
      '034541826X',
    );
    expect(wantedEditionLabel({ isbn13: null, isbn10: null, format: 'fb2' })).toBe('fb2');
  });

  it('renders a placeholder for editions without any identifier', () => {
    expect(wantedEditionLabel({ isbn13: null, isbn10: null, format: null })).toBe(
      'Unknown edition',
    );
  });
});

describe('bookManagementErrorText', () => {
  it('maps the actionable codes to specific sentences', () => {
    expect(bookManagementErrorText(new ApiError(404, { error: 'author_not_found' }))).toBe(
      'Author not found.',
    );
    expect(bookManagementErrorText(new ApiError(404, { error: 'book_not_found' }))).toBe(
      'Book not found.',
    );
    expect(bookManagementErrorText(new ApiError(400, { error: 'unknown_profile' }))).toBe(
      'That quality profile no longer exists.',
    );
  });

  it('falls back for generic 404s and other statuses', () => {
    expect(bookManagementErrorText(new ApiError(404, { error: 'not_found' }))).toBe('Not found.');
    expect(bookManagementErrorText(new ApiError(500, null))).toBe('Request failed (HTTP 500).');
  });

  it('handles non-API errors', () => {
    expect(bookManagementErrorText(new Error('boom'))).toBe('Something went wrong.');
  });
});

describe('authorPhotoUrl (issue #192)', () => {
  it('derives the covers URL from an OpenLibrary author key', () => {
    expect(authorPhotoUrl('OL27695A')).toBe(
      'https://covers.openlibrary.org/a/olid/OL27695A-M.jpg',
    );
  });

  it('returns null for unmatched authors', () => {
    expect(authorPhotoUrl(null)).toBeNull();
  });

  it('returns null for malformed keys rather than building a guessed URL', () => {
    expect(authorPhotoUrl('')).toBeNull();
    expect(authorPhotoUrl('OL27695')).toBeNull();
    expect(authorPhotoUrl('OL27695W')).toBeNull();
    expect(authorPhotoUrl('ol27695a')).toBeNull();
    expect(authorPhotoUrl('OL27695A/../../etc/passwd')).toBeNull();
  });
});