import type { BookFileQuality, BookWantedEditionDto } from '@mediarr/shared';
import { ApiError } from '../lib/api';

/**
 * Pure display + error text for the Books pages (issue #46), kept out of
 * the components so the text is unit-testable — the books counterpart of
 * music-helpers.ts. Books grade on format (#45): badges show the format;
 * there is no bitrate concept (that is music-only).
 */

function apiErrorCode(error: ApiError): string {
  const body = error.body as { error?: unknown } | null;
  return body !== null && typeof body.error === 'string' ? body.error : '';
}

/** Catalog label for a format — the profile allow-list chips reuse it. */
export function bookFormatLabel(format: string): string {
  return format.toUpperCase();
}

/**
 * Badge text for a graded edition quality (issue #46): "EPUB". Ungraded
 * rows (null) render no badge rather than a placeholder — the
 * never-guessed rule the module pins (#45).
 */
export function bookQualityBadgeText(quality: BookFileQuality | null): string | null {
  return quality === null ? null : bookFormatLabel(quality.format);
}

/**
 * Wanted-row edition label (issue #46): the edition's best identifier —
 * ISBN-13, else ISBN-10, else the raw format token. The row's link names
 * its book, so the label only disambiguates editions of the same book.
 */
export function wantedEditionLabel(
  edition: Pick<BookWantedEditionDto, 'isbn13' | 'isbn10' | 'format'>,
): string {
  return edition.isbn13 ?? edition.isbn10 ?? edition.format ?? 'Unknown edition';
}

/**
 * Error text for the books management flows (issue #46): the monitored
 * toggles and the author profile assignment are the states a user can act
 * on (the row went away, the profile was deleted), so they get specific
 * sentences. Books have no identify flow, so no provider codes appear here.
 */
export function bookManagementErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    const code = apiErrorCode(error);
    if (code === 'author_not_found') {
      return 'Author not found.';
    }
    if (code === 'book_not_found') {
      return 'Book not found.';
    }
    if (code === 'unknown_profile') {
      return 'That quality profile no longer exists.';
    }
    if (error.status === 404) {
      return 'Not found.';
    }
    return `Request failed (HTTP ${error.status}).`;
  }
  return 'Something went wrong.';
}