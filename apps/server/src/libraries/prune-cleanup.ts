import { inArray } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Clears the file state of module rows whose synced media-server items
 * vanished from a library that still exists (#277). Every media-item link is
 * an FK with `on delete set null`, so the link itself clears when the item
 * row goes away — but
 * file_path and quality are ordinary columns that would stay stale, and
 * every "missing" predicate (the wanted sweeps, the missing views, the
 * calendar, the re-grab shield) treats a row as present while either file
 * slot is filled. Without this, a pruned item leaves its row permanently
 * "present" and the auto-searches have nothing to do.
 *
 * Not for removing a whole library or media server: that says nothing about
 * the files on disk, so those rows stay owned instead of becoming wanted and
 * being downloaded again.
 *
 * Callers must run this BEFORE deleting the items: once the item rows are
 * gone the FK has already nulled the links, and the referencing module
 * rows can no longer be found by item id.
 *
 * Covers every table carrying a media-item link: movies, tv_episodes,
 * music_tracks and book_editions clear file_path + quality; music_albums
 * clears quality only (album files live on the tracks); music_artists has
 * no file-state columns and needs no clearing.
 */

/** Keeps single statements well under the Postgres parameter limit. */
const BATCH_SIZE = 500;

function chunk<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    batches.push(items.slice(i, i + size));
  }
  return batches;
}

export async function clearModuleFileState(
  db: MediarrDb,
  mediaItemIds: string[],
): Promise<void> {
  for (const batch of chunk(mediaItemIds, BATCH_SIZE)) {
    await db
      .update(schema.movies)
      .set({ filePath: null, quality: null })
      .where(inArray(schema.movies.mediaItemId, batch));
    await db
      .update(schema.tvEpisodes)
      .set({ filePath: null, quality: null })
      .where(inArray(schema.tvEpisodes.mediaItemId, batch));
    await db
      .update(schema.musicTracks)
      .set({ filePath: null, quality: null })
      .where(inArray(schema.musicTracks.mediaItemId, batch));
    await db
      .update(schema.bookEditions)
      .set({ filePath: null, quality: null })
      .where(inArray(schema.bookEditions.mediaItemId, batch));
    await db
      .update(schema.musicAlbums)
      .set({ quality: null })
      .where(inArray(schema.musicAlbums.mediaItemId, batch));
  }
}