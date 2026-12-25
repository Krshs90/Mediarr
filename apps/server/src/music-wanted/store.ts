import { and, asc, eq, exists, inArray, isNull, lt, notExists, notInArray, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Persistence surface for the wanted-album sweep (#161): which albums are
 * incomplete and when the sweep last looked at each. Mirrors the
 * wanted-movie store (#145) — but music's library is hierarchical and its
 * files live on the tracks, so "missing" is a track-level check the store
 * answers with EXISTS subqueries. Never-searched albums sort first
 * (coalesced to -infinity), then least-recently-searched, then oldest
 * tracked — the same backlog-rotation posture as the other sweeps.
 */
export interface MusicWantedRow {
  albumId: string;
  albumTitle: string;
  artistName: string;
  /** The artist's assigned profile; null → the module's default (#41). */
  artistQualityProfileId: string | null;
  lastWantedSearchAt: Date | null;
}

export interface MusicWantedStore {
  /**
   * Incomplete albums eligible for a search: monitored (artist AND album,
   * like TV's series and episode, #297), not matched to a
   * synced media-server item — the same missing definition the movie
   * sweep uses (#26's posture: media-item-linked rows are managed by the
   * sync/attribution flow, never auto-searched) — and carrying at least
   * one track without a file, or no tracks at all (a synced container
   * without track items is missing too). Album rows always arrive with
   * their tracks (import and sync create them together), so a file-less
   * track IS the missing state; a complete album is never re-searched —
   * below-cutoff upgrades stay manual, like #145. Not searched within
   * the cooldown; never-searched albums sort first, so a backlog of
   * unmatchable releases can't starve the queue.
   * `excludeIds` are left out before the limit applies: dropped after it,
   * they would keep their place at the front and crowd out the rest (#294).
   */
  listWanted(
    cooldownBefore: Date,
    limit: number,
    excludeIds: ReadonlySet<string>,
  ): Promise<MusicWantedRow[]>;
  /** Stamps the search time so the cooldown applies; empty input is a no-op. */
  markSearched(albumIds: string[], at: Date): Promise<void>;
}

export function createMusicWantedStore(db: MediarrDb): MusicWantedStore {
  const albums = schema.musicAlbums;
  const artists = schema.musicArtists;
  const tracks = schema.musicTracks;

  return {
    async listWanted(cooldownBefore, limit, excludeIds) {
      return db
        .select({
          albumId: albums.id,
          albumTitle: albums.title,
          artistName: artists.name,
          artistQualityProfileId: artists.qualityProfileId,
          lastWantedSearchAt: albums.lastWantedSearchAt,
        })
        .from(albums)
        .innerJoin(artists, eq(albums.artistId, artists.id))
        .where(
          and(
            eq(artists.monitored, true),
            eq(albums.monitored, true),
            isNull(albums.mediaItemId),
            // The missing check: a track without a file, or no tracks.
            or(
              notExists(
                db
                  .select({ trackId: tracks.id })
                  .from(tracks)
                  .where(eq(tracks.albumId, albums.id)),
              ),
              exists(
                db
                  .select({ trackId: tracks.id })
                  .from(tracks)
                  .where(and(eq(tracks.albumId, albums.id), isNull(tracks.filePath))),
              ),
            ),
            excludeIds.size > 0 ? notInArray(albums.id, [...excludeIds]) : undefined,
            // Cooldown: recently searched albums are skipped; NULL (never
            // searched) always qualifies.
            or(
              isNull(albums.lastWantedSearchAt),
              lt(albums.lastWantedSearchAt, cooldownBefore),
            ),
          ),
        )
        .orderBy(
          sql`coalesce(${albums.lastWantedSearchAt}, '-infinity'::timestamptz) ASC`,
          asc(albums.createdAt),
        )
        .limit(limit);
    },

    async markSearched(albumIds, at) {
      if (albumIds.length === 0) {
        return;
      }
      await db
        .update(albums)
        .set({ lastWantedSearchAt: at })
        .where(inArray(albums.id, albumIds));
    },
  };
}