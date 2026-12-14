import {
  MOVIE_NAMING_DEFAULT_FORMAT,
  parseMovieNamingFormat,
  type MovieNamingDto,
  type MovieNamingPreviewDto,
} from '@mediarr/shared';
import { renderMovieFileName } from '@mediarr/module-movies';
import type { MovieNamingStore } from './store.js';

/**
 * Movie-naming service (issue #37): config + preview only — no disk writes
 * anywhere; actual file renaming is M10. Mirrors the episode-naming
 * service (#111). Rendering itself is the movies module's pure renderer;
 * this layer validates the stored format and assembles preview rows.
 */

/** Static error codes only — never derived from user input or upstream bodies. */
export class MovieNamingError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** Static parse reason for invalid formats. */
    readonly reason?: 'empty' | 'too_long' | 'unknown_placeholder',
    /** The offending `{...}` tokens when the reason is unknown_placeholder. */
    readonly unknownPlaceholders?: string[],
  ) {
    super(code);
    this.name = 'MovieNamingError';
  }
}

export interface MovieNamingServiceDeps {
  store: MovieNamingStore;
}

export interface MovieNamingService {
  /** The stored format, or the Radarr-like default when nothing was PUT. */
  getFormat(): Promise<MovieNamingDto>;
  setFormat(format: string): Promise<MovieNamingDto>;
  /**
   * Renders one tracked movie. An explicit `format` previews an
   * in-progress edit live (mirrors issue #112 for episodes) without
   * storing anything; it is validated exactly like a stored format.
   * Omitted → the stored format.
   */
  preview(movieId: string, format?: string): Promise<MovieNamingPreviewDto>;
}

export function createMovieNamingService(deps: MovieNamingServiceDeps): MovieNamingService {
  function assertValidFormat(format: string): string {
    const parsed = parseMovieNamingFormat(format);
    if (!parsed.ok) {
      throw new MovieNamingError(400, 'invalid_format', parsed.reason, parsed.unknown);
    }
    return parsed.format;
  }

  async function currentFormat(): Promise<string> {
    const stored = await deps.store.getFormat();
    return stored ?? MOVIE_NAMING_DEFAULT_FORMAT;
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

    async preview(movieId, format) {
      const effectiveFormat =
        format !== undefined ? assertValidFormat(format) : await currentFormat();
      const row = await deps.store.getMoviePreviewRow(movieId);
      if (!row) {
        throw new MovieNamingError(404, 'movie_not_found');
      }
      const fileName = renderMovieFileName(effectiveFormat, {
        title: row.title,
        year: row.year,
      });
      return {
        movieId,
        fileName,
        // An unassigned movie previews as the bare filename — no directory.
        path: row.path === null ? null : `${row.path}/${fileName}`,
      };
    },
  };
}