import {
  BOOK_NAMING_DEFAULT_FORMAT,
  parseBookNamingFormat,
  type BookNamingDto,
  type BookNamingPreviewDto,
} from '@mediarr/shared';
import { renderBookEditionFileName } from '@mediarr/module-books';
import type { BookNamingStore } from './store.js';

/**
 * Book-naming service (issue #45): config + preview only — no disk writes
 * anywhere; actual file renaming is M10. Mirrors the music-naming service
 * (#41). Rendering itself is the books module's pure renderer; this layer
 * validates the stored format and assembles preview rows.
 */

/** Static error codes only — never derived from user input or upstream bodies. */
export class BookNamingError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** Static parse reason for invalid formats. */
    readonly reason?: 'empty' | 'too_long' | 'unknown_placeholder',
    /** The offending `{...}` tokens when the reason is unknown_placeholder. */
    readonly unknownPlaceholders?: string[],
  ) {
    super(code);
    this.name = 'BookNamingError';
  }
}

export interface BookNamingServiceDeps {
  store: BookNamingStore;
}

export interface BookNamingService {
  /** The stored format, or the Readarr-like default when nothing was PUT. */
  getFormat(): Promise<BookNamingDto>;
  setFormat(format: string): Promise<BookNamingDto>;
  /**
   * Renders one tracked edition. An explicit `format` previews an
   * in-progress edit live (mirrors issues #112/#37) without storing
   * anything; it is validated exactly like a stored format. Omitted → the
   * stored format.
   */
  preview(editionId: string, format?: string): Promise<BookNamingPreviewDto>;
}

export function createBookNamingService(deps: BookNamingServiceDeps): BookNamingService {
  function assertValidFormat(format: string): string {
    const parsed = parseBookNamingFormat(format);
    if (!parsed.ok) {
      throw new BookNamingError(400, 'invalid_format', parsed.reason, parsed.unknown);
    }
    return parsed.format;
  }

  async function currentFormat(): Promise<string> {
    const stored = await deps.store.getFormat();
    return stored ?? BOOK_NAMING_DEFAULT_FORMAT;
  }

  return {
    async getFormat() {
      return { format: await currentFormat() };
    },

    async setFormat(format) {
      const valid = assertValidFormat(format);
      await deps.store.setFormat(valid);
      return { format: valid };
    },

    async preview(editionId, format) {
      const effectiveFormat =
        format !== undefined ? assertValidFormat(format) : await currentFormat();
      const row = await deps.store.getEditionPreviewRow(editionId);
      if (!row) {
        throw new BookNamingError(404, 'edition_not_found');
      }
      const fileName = renderBookEditionFileName(effectiveFormat, {
        author: row.authorName,
        title: row.bookTitle,
        year: row.year,
      });
      return {
        editionId,
        fileName,
        // An unassigned author previews as the bare filename — no
        // directory. The book-directory level a real layout needs lands
        // with M10's renaming execution.
        path: row.authorPath === null ? null : `${row.authorPath}/${fileName}`,
      };
    },
  };
}
