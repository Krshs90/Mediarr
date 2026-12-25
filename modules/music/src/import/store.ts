import { and, eq, inArray, isNull, ne, notExists, or, sql } from 'drizzle-orm';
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
  /** The folders of the item's library; absent when the server names none. */
  libraryRoots?: readonly string[] | undefined;
}

/**
 * A synced artist/album container item (issue #172). The walkers sync
 * every item under a library, so Jellyfin's musicartist/musicalbum rows
 * arrive here with their folder path (and their provider ids) — the
 * engine links tracked rows to them by path prefix instead of titles.
 */
export interface MusicContainerItemRow {
  id: string;
  contentType: 'musicartist' | 'musicalbum';
  /** Walker-reported folder path; null when the server reports none. */
  filePath: string | null;
  /**
   * Walker-reported provider ids (issue #173's backfill source — real
   * libraries carry the MusicBrainz ids HERE, never on the audio items);
   * null when the item reports none.
   */
  providerIds: Record<string, unknown> | null;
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
  /** Tracked release-group MBID — rejects conflicting lone title matches (#276). */
  releaseGroupId: string | null;
  /** The synced container the album is linked to (#172); null when unlinked. */
  mediaItemId: string | null;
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
  /**
   * Every artist/album container item under the same libraries (issue
   * #172) — the artwork/media-item link targets the import engine reads,
   * and the MBID backfill (#173) reads their provider ids from.
   */
  listMusicContainerItems(): Promise<MusicContainerItemRow[]>;
  /**
   * Links an artist to its synced media-server item, only when unlinked
   * (set-when-null); resolves true when THIS call wrote the link.
   */
  linkArtistMediaItem(artistId: string, mediaItemId: string): Promise<boolean>;
  /** Set-when-null album link; resolves true when THIS call wrote it. */
  linkAlbumMediaItem(albumId: string, mediaItemId: string): Promise<boolean>;
  /**
   * Backfills an artist's MusicBrainz id from its synced container item's
   * provider ids (issue #173), only when null — an already-matched or
   * user-confirmed id is never overwritten; resolves true when THIS call
   * wrote the id.
   */
  backfillArtistMbid(artistId: string, artistMbid: string): Promise<boolean>;
  /** Set-when-null release-group backfill (issue #173); same contract. */
  backfillAlbumReleaseGroupId(albumId: string, releaseGroupId: string): Promise<boolean>;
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
  /**
   * Deletes the stale track rows of one media item (#293): rows linked to
   * the item whose (album, disc, track) tuple no longer matches the item's
   * current attribution. A moved or renumbered track upserts under its new
   * tuple and would leave its old row behind — one file owns one row.
   * Returns the album of each deleted row, one entry per row.
   */
  deleteStaleTracksForItem(
    mediaItemId: string,
    albumId: string,
    discNumber: number,
    trackNumber: number,
  ): Promise<string[]>;
  /**
   * Deletes an album that has no track rows left (#293); true when it was
   * deleted. The engine only calls this for albums whose stale tracks it
   * just removed: an empty album reads as missing to the wanted sweep.
   */
  deleteAlbumIfEmpty(albumId: string): Promise<boolean>;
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
          libraryPath: schema.mediaLibraries.path,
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
        // The sync joins a library's folders with "|".
        libraryRoots: row.libraryPath?.split('|').filter((root) => root !== ''),
      }));
    },

    async listMusicContainerItems() {
      const rows = await db
        .select({
          id: schema.mediaItems.id,
          contentType: schema.mediaItems.contentType,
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
        // The inArray filter guarantees the value set; drizzle still types
        // contentType as the raw column type.
        .where(inArray(schema.mediaItems.contentType, ['musicartist', 'musicalbum']));
      return rows.map((row) => {
        const details = (row.details ?? null) as Record<string, unknown> | null;
        const rawPath = details === null ? null : details.filePath;
        const rawIds = details === null ? null : details.providerIds;
        return {
          id: row.id,
          contentType: row.contentType as 'musicartist' | 'musicalbum',
          filePath: typeof rawPath === 'string' && rawPath.length > 0 ? rawPath : null,
          providerIds:
            typeof rawIds === 'object' && rawIds !== null
              ? (rawIds as Record<string, unknown>)
              : null,
        };
      });
    },

    async linkArtistMediaItem(artistId, mediaItemId) {
      const updated = await db
        .update(schema.musicArtists)
        .set({ mediaItemId })
        .where(
          and(eq(schema.musicArtists.id, artistId), isNull(schema.musicArtists.mediaItemId)),
        )
        .returning({ id: schema.musicArtists.id });
      return updated.length > 0;
    },

    async linkAlbumMediaItem(albumId, mediaItemId) {
      const updated = await db
        .update(schema.musicAlbums)
        .set({ mediaItemId })
        .where(and(eq(schema.musicAlbums.id, albumId), isNull(schema.musicAlbums.mediaItemId)))
        .returning({ id: schema.musicAlbums.id });
      return updated.length > 0;
    },

    async backfillArtistMbid(artistId, artistMbid) {
      const updated = await db
        .update(schema.musicArtists)
        .set({ artistMbid })
        .where(
          and(eq(schema.musicArtists.id, artistId), isNull(schema.musicArtists.artistMbid)),
        )
        .returning({ id: schema.musicArtists.id });
      return updated.length > 0;
    },

    async backfillAlbumReleaseGroupId(albumId, releaseGroupId) {
      const updated = await db
        .update(schema.musicAlbums)
        .set({ releaseGroupId })
        .where(
          and(
            eq(schema.musicAlbums.id, albumId),
            isNull(schema.musicAlbums.releaseGroupId),
          ),
        )
        .returning({ id: schema.musicAlbums.id });
      return updated.length > 0;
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
          releaseGroupId: schema.musicAlbums.releaseGroupId,
          mediaItemId: schema.musicAlbums.mediaItemId,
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
          releaseGroupId: schema.musicAlbums.releaseGroupId,
          mediaItemId: schema.musicAlbums.mediaItemId,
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
          releaseGroupId: schema.musicAlbums.releaseGroupId,
          mediaItemId: schema.musicAlbums.mediaItemId,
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

    async deleteStaleTracksForItem(mediaItemId, albumId, discNumber, trackNumber) {
      const deleted = await db
        .delete(schema.musicTracks)
        .where(
          and(
            eq(schema.musicTracks.mediaItemId, mediaItemId),
            or(
              ne(schema.musicTracks.albumId, albumId),
              ne(schema.musicTracks.discNumber, discNumber),
              // track_number is nullable — = / <> would silently skip the
              // nulls instead of treating them as mismatches.
              sql`${schema.musicTracks.trackNumber} IS DISTINCT FROM ${trackNumber}`,
            ),
          ),
        )
        .returning({ albumId: schema.musicTracks.albumId });
      return deleted.map((row) => row.albumId);
    },

    async deleteAlbumIfEmpty(albumId) {
      const deleted = await db
        .delete(schema.musicAlbums)
        .where(
          and(
            eq(schema.musicAlbums.id, albumId),
            notExists(
              db
                .select({ id: schema.musicTracks.id })
                .from(schema.musicTracks)
                .where(eq(schema.musicTracks.albumId, albumId)),
            ),
          ),
        )
        .returning({ id: schema.musicAlbums.id });
      return deleted.length > 0;
    },
  };
}