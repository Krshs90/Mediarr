import type {
  BookAuthorMetadata,
  BookEditionMetadata,
  BookMetadataSearchHit,
  BookWorkMetadata,
} from '@mediarr/shared';

/**
 * Books metadata source (M7, issue #43). OpenLibrary is the only provider —
 * Readarr parity: Readarr's original GoodReads source is dead, and
 * OpenLibrary is its successor (free, anonymous, comprehensive). Google
 * Books was evaluated and documented as a non-goal for now (issue #43):
 * anonymous requests answer 429 with a zero per-project daily quota, so it
 * is unusable without a Google Cloud project + API key + quota management.
 * A secondary provider stays swappable behind this interface if evidence
 * ever demands it.
 *
 * ASIN lookup is unsupported: OpenLibrary parses an `asin:` search
 * qualifier but indexes no ASINs (live-verified: 200 with zero hits), so
 * the done-when's "title/ISBN/ASIN" reduces to title/ISBN in practice.
 *
 * Cover art needs no manifest round-trip (unlike CASA): covers.openlibrary.org
 * URLs are deterministic from a cover id, so the client builds them and the
 * UI degrades to a fallback tile when an id goes stale.
 *
 * Failures surface as BooksMetadataError with a static reason code —
 * upstream bodies, URLs and query text never leak into messages, mirroring
 * MusicMetadataError. There is no `unauthorized` reason: OpenLibrary is
 * anonymous (a descriptive User-Agent is required by their policy, not a
 * credential), so the movies module's 503 provider_not_configured path has
 * no counterpart here.
 */
export interface BooksMetadataProvider {
  searchBooks(query: string): Promise<BookMetadataSearchHit[]>;
  /** Null when OpenLibrary has no author with that key. */
  getAuthor(authorKey: string): Promise<BookAuthorMetadata | null>;
  /** Null when OpenLibrary has no work with that key. */
  getWork(workKey: string): Promise<BookWorkMetadata | null>;
  /** Null when OpenLibrary has no edition with that key. */
  getEdition(editionKey: string): Promise<BookEditionMetadata | null>;
}

export type BooksMetadataErrorReason =
  | 'not_found'
  | 'rate_limited'
  | 'upstream'
  | 'timeout'
  | 'unreachable'
  | 'invalid_response';

export class BooksMetadataError extends Error {
  readonly reason: BooksMetadataErrorReason;

  constructor(reason: BooksMetadataErrorReason) {
    super(`books metadata provider failure: ${reason}`);
    this.name = 'BooksMetadataError';
    this.reason = reason;
  }
}