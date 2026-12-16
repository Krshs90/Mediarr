import {
  MUSIC_NAMING_DEFAULT_FORMAT,
  parseMusicNamingFormat,
  type MusicNamingDto,
  type MusicNamingPreviewDto,
} from '@mediarr/shared';
import { renderMusicTrackFileName } from '@mediarr/module-music';
import type { MusicNamingStore } from './store.js';

/**
 * Music-naming service (issue #41): config + preview only — no disk writes
 * anywhere; actual file renaming is M10. Mirrors the movie-naming service
 * (#37). Rendering itself is the music module's pure renderer; this layer
 * validates the stored format and assembles preview rows.
 */

/** Static error codes only — never derived from user input or upstream bodies. */
export class MusicNamingError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** Static parse reason for invalid formats. */
    readonly reason?: 'empty' | 'too_long' | 'unknown_placeholder',
    /** The offending `{...}` tokens when the reason is unknown_placeholder. */
    readonly unknownPlaceholders?: string[],
  ) {
    super(code);
    this.name = 'MusicNamingError';
  }
}

export interface MusicNamingServiceDeps {
  store: MusicNamingStore;
}

export interface MusicNamingService {
  /** The stored format, or the Kodi-library-like default when nothing was PUT. */
  getFormat(): Promise<MusicNamingDto>;
  setFormat(format: string): Promise<MusicNamingDto>;
  /**
   * Renders one tracked track. An explicit `format` previews an
   * in-progress edit live (mirrors issues #112/#37) without storing
   * anything; it is validated exactly like a stored format. Omitted → the
   * stored format.
   */
  preview(trackId: string, format?: string): Promise<MusicNamingPreviewDto>;
}

export function createMusicNamingService(deps: MusicNamingServiceDeps): MusicNamingService {
  function assertValidFormat(format: string): string {
    const parsed = parseMusicNamingFormat(format);
    if (!parsed.ok) {
      throw new MusicNamingError(400, 'invalid_format', parsed.reason, parsed.unknown);
    }
    return parsed.format;
  }

  async function currentFormat(): Promise<string> {
    const stored = await deps.store.getFormat();
    return stored ?? MUSIC_NAMING_DEFAULT_FORMAT;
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

    async preview(trackId, format) {
      const effectiveFormat =
        format !== undefined ? assertValidFormat(format) : await currentFormat();
      const row = await deps.store.getTrackPreviewRow(trackId);
      if (!row) {
        throw new MusicNamingError(404, 'track_not_found');
      }
      const fileName = renderMusicTrackFileName(effectiveFormat, {
        artist: row.artistName,
        album: row.albumTitle,
        year: row.year,
        trackNumber: row.trackNumber,
        title: row.title,
      });
      return {
        trackId,
        fileName,
        // An unassigned artist previews as the bare filename — no
        // directory. The album-directory level a real layout needs lands
        // with M10's renaming execution.
        path: row.artistPath === null ? null : `${row.artistPath}/${fileName}`,
      };
    },
  };
}