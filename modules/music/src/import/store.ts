import { and, eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { MusicFileQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the music import engine (issue #160) needs,
 * so attribution logic is testable without a live Postgres — same pattern
 * as MovieImportStore in the movies module and TvImportStore in TV.
 */

/** A synced audio item (media_items joined to a 'music' media library). */
export interface MusicImportItemRow {
  id: string;
  title: string;
  /** Server-reported album/track year; null when the server has none. */
  year: number | null;
  /** Walker details (issue #86 contract); `details` is jsonb, so unknown. */
  details: Record<string, unknown> | null;
}

export interface MusicArtistRow {
  id: string;
  name: string;
}

export interface MusicAlbumRow {
  id: string;
  artistId: string;
  title: string;
  /** Tracked year — the engine uses it to break title ties (editions). */
  year: number | null;
}

export interface MusicTrackWrite {
  albumId: string;
  discNumber: number;
  trackNumber: number;
  title: string;
  /** Milliseconds from the walker's runTicks; null when absent. */
  durationMs: number | null;
  /** Graded file quality (issue #41); null when the extension doesn't parse. */
  quality: MusicFileQuality | null;
  mediaItemId: string;
  filePath: string;
}

export interface MusicImportStore {
  /** Every audio item under libraries mapped to the 'music' module. */
  listMusicAudioItems(): Promise<MusicImportItemRow[]>;
  findArtistByMbid(artistMbid: string): Promise<MusicArtistRow | null>;
  findArtistByName(name: string): Promise<MusicArtistRow | null>;
  createArtist(row: { name: string; artistMbid: string | null }): Promise<MusicArtistRow>;
  findAlbumByReleaseGroupId(releaseGroupId: string): Promise<MusicAlbumRow | null>;
  /** All exact-title matches under one artist — the engine breaks ties by
   *  year, never guesses (editions share artist+title by design). */
  findAlbumsByTitle(artistId: string, title: string): Promise<MusicAlbumRow[]>;
  createAlbum(row: {
    artistId: string;
    title: string;
    year: number | null;
    releaseGroupId: string | null;
  }): Promise<MusicAlbumRow>;
  /** Insert-or-update by (albumId, discNumber, trackNumber); re-imports
   *  refresh the file link instead of duplicating rows. */
  upsertTrack(write: MusicTrackWrite): Promise<void>;
}

export function createMusicImportStore(db: MediarrDb): MusicImportStore {
  return {
    async listMusicAudioItems() {
      const rows = await db
        .select({
          id: schema.mediaItems.id,
          title: schema.mediaItems.title,
          year: schema.mediaItems.year,
          details: schema.mediaItems.details,
        })
        .from(schema.mediaItems)
        .innerJoin(
          schema.mediaLibraries,
          and(
            eq(schema.mediaItems.mediaLibraryId, schema.mediaLibraries.id),
            eq(schema.mediaLibraries.moduleId, 'music'),
          ),
        )
        .where(eq(schema.mediaItems.contentType, 'audio'));
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        year: row.year,
        details: (row.details ?? null) as Record<string, unknown> | null,
      }));
    },

    async findArtistByMbid(artistMbid) {
      const [row] = await db
        .select({ id: schema.musicArtists.id, name: schema.musicArtists.name })
        .from(schema.musicArtists)
        .where(eq(schema.musicArtists.artistMbid, artistMbid))
        .limit(1);
      return row ?? null;
    },

    async findArtistByName(name) {
      const [row] = await db
        .select({ id: schema.musicArtists.id, name: schema.musicArtists.name })
        .from(schema.musicArtists)
        .where(eq(schema.musicArtists.name, name))
        .limit(1);
      return row ?? null;
    },

    async createArtist(row) {
      const [created] = await db
        .insert(schema.musicArtists)
        .values({ name: row.name, artistMbid: row.artistMbid })
        .returning({ id: schema.musicArtists.id, name: schema.musicArtists.name });
      if (!created) {
        throw new Error('Music artist insert returned no row');
      }
      return created;
    },

    async findAlbumByReleaseGroupId(releaseGroupId) {
      const [row] = await db
        .select({
          id: schema.musicAlbums.id,
          artistId: schema.musicAlbums.artistId,
          title: schema.musicAlbums.title,
          year: schema.musicAlbums.year,
        })
        .from(schema.musicAlbums)
        .where(eq(schema.musicAlbums.releaseGroupId, releaseGroupId))
        .limit(1);
      return row ?? null;
    },

    async findAlbumsByTitle(artistId, title) {
      return db
        .select({
          id: schema.musicAlbums.id,
          artistId: schema.musicAlbums.artistId,
          title: schema.musicAlbums.title,
          year: schema.musicAlbums.year,
        })
        .from(schema.musicAlbums)
        .where(and(eq(schema.musicAlbums.artistId, artistId), eq(schema.musicAlbums.title, title)));
    },

    async createAlbum(row) {
      const [created] = await db
        .insert(schema.musicAlbums)
        .values({
          artistId: row.artistId,
          title: row.title,
          year: row.year,
          releaseGroupId: row.releaseGroupId,
        })
        .returning({
          id: schema.musicAlbums.id,
          artistId: schema.musicAlbums.artistId,
          title: schema.musicAlbums.title,
          year: schema.musicAlbums.year,
        });
      if (!created) {
        throw new Error('Music album insert returned no row');
      }
      return created;
    },

    async upsertTrack(write) {
      await db
        .insert(schema.musicTracks)
        .values({
          albumId: write.albumId,
          discNumber: write.discNumber,
          trackNumber: write.trackNumber,
          title: write.title,
          durationMs: write.durationMs,
          quality: write.quality,
          mediaItemId: write.mediaItemId,
          filePath: write.filePath,
        })
        .onConflictDoUpdate({
          // trackNumber is engine-guarded non-null, so the unique index
          // always forms a conflict target on re-imports.
          target: [
            schema.musicTracks.albumId,
            schema.musicTracks.discNumber,
            schema.musicTracks.trackNumber,
          ],
          set: {
            title: write.title,
            durationMs: write.durationMs,
            quality: write.quality,
            mediaItemId: write.mediaItemId,
            filePath: write.filePath,
          },
        });
    },
  };
}