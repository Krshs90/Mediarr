import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Persistence surface the music-management service (issue #42) needs, so
 * the mutation logic is testable without a live Postgres — same pattern as
 * MovieAdminStore in movie-management/store.ts. Lidarr monitors at both
 * levels, so the store writes both tables; no provider-id writes exist
 * for music (MBID matching happens during import, #160).
 */
export interface MusicAdminStore {
  /** Writes the artist's monitored flag; false when no such artist exists. */
  setArtistMonitored(id: string, monitored: boolean): Promise<boolean>;
  /** Writes the album's monitored flag; false when no such album exists. */
  setAlbumMonitored(id: string, monitored: boolean): Promise<boolean>;
  /** The album's id when it exists — the grab mount's scope check (#161). */
  getAlbum(id: string): Promise<{ id: string } | null>;
}

export function createMusicManagementStore(db: MediarrDb): MusicAdminStore {
  return {
    async setArtistMonitored(id, monitored) {
      const [updated] = await db
        .update(schema.musicArtists)
        .set({ monitored })
        .where(eq(schema.musicArtists.id, id))
        .returning({ id: schema.musicArtists.id });
      return updated !== undefined;
    },

    async setAlbumMonitored(id, monitored) {
      const [updated] = await db
        .update(schema.musicAlbums)
        .set({ monitored })
        .where(eq(schema.musicAlbums.id, id))
        .returning({ id: schema.musicAlbums.id });
      return updated !== undefined;
    },

    async getAlbum(id) {
      const [row] = await db
        .select({ id: schema.musicAlbums.id })
        .from(schema.musicAlbums)
        .where(eq(schema.musicAlbums.id, id))
        .limit(1);
      return row ?? null;
    },
  };
}