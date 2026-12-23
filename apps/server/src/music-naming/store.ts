import { eq } from 'drizzle-orm';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';

/**
 * Minimal persistence surface the music-naming service (issue #41) needs —
 * the third consumer of the generic `settings` table, following the key
 * convention the episode-naming store (#111) set: dot-namespaced by
 * module. This feature owns 'music.naming-format'. Same test seam as
 * MovieNamingStore in movie-naming/store.ts.
 */
export const MUSIC_NAMING_FORMAT_KEY = 'music.naming-format';

/** One tracked track, in the shape the preview renderer needs (#41). */
export interface MusicNamingPreviewRow {
  trackId: string;
  artistName: string;
  albumTitle: string;
  year: number | null;
  trackNumber: number | null;
  title: string | null;
  /** The artist's folder on disk; null until a root folder assigns one. */
  artistPath: string | null;
}

export interface MusicNamingStore {
  /** The stored format, or null when nothing was ever PUT. */
  getFormat(): Promise<string | null>;
  setFormat(format: string): Promise<void>;
  getTrackPreviewRow(trackId: string): Promise<MusicNamingPreviewRow | null>;
}

export function createMusicNamingStore(db: MediarrDb): MusicNamingStore {
  return {
    async getFormat() {
      const [row] = await db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, MUSIC_NAMING_FORMAT_KEY))
        .limit(1);
      if (!row) {
        return null;
      }
      // The value is jsonb and only this service writes it, so a
      // non-string means data corruption, not user error.
      if (typeof row.value !== 'string') {
        throw new StoredDataError(
          `invalid_setting.${MUSIC_NAMING_FORMAT_KEY}`,
          'Stored music-naming format is not a string',
        );
      }
      return row.value;
    },

    async setFormat(format) {
      await db
        .insert(schema.settings)
        .values({ key: MUSIC_NAMING_FORMAT_KEY, value: format })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: format, updatedAt: new Date() },
        });
    },

    async getTrackPreviewRow(trackId) {
      const [row] = await db
        .select({
          trackId: schema.musicTracks.id,
          artistName: schema.musicArtists.name,
          albumTitle: schema.musicAlbums.title,
          year: schema.musicAlbums.year,
          trackNumber: schema.musicTracks.trackNumber,
          title: schema.musicTracks.title,
          artistPath: schema.musicArtists.path,
        })
        .from(schema.musicTracks)
        .innerJoin(
          schema.musicAlbums,
          eq(schema.musicTracks.albumId, schema.musicAlbums.id),
        )
        .innerJoin(schema.musicArtists, eq(schema.musicAlbums.artistId, schema.musicArtists.id))
        .where(eq(schema.musicTracks.id, trackId))
        .limit(1);
      return row ?? null;
    },
  };
}