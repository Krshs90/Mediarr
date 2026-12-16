import type { MusicAdminStore } from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class MusicManagementError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'MusicManagementError';
  }
}

export interface MusicManagementServiceDeps {
  store: MusicAdminStore;
}

export interface MusicManagementService {
  setArtistMonitored(
    artistId: string,
    monitored: boolean,
  ): Promise<{ artistId: string; monitored: boolean }>;
  setAlbumMonitored(
    albumId: string,
    monitored: boolean,
  ): Promise<{ albumId: string; monitored: boolean }>;
}

export function createMusicManagementService(
  deps: MusicManagementServiceDeps,
): MusicManagementService {
  return {
    async setArtistMonitored(artistId, monitored) {
      if (!(await deps.store.setArtistMonitored(artistId, monitored))) {
        throw new MusicManagementError(404, 'artist_not_found');
      }
      return { artistId, monitored };
    },

    async setAlbumMonitored(albumId, monitored) {
      if (!(await deps.store.setAlbumMonitored(albumId, monitored))) {
        throw new MusicManagementError(404, 'album_not_found');
      }
      return { albumId, monitored };
    },
  };
}