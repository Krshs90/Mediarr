import { eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type MediarrDb } from '@mediarr/db';
import {
  MUSIC_FILE_QUALITY,
  MUSIC_QUALITY,
  type MusicFileQuality,
  type MusicQuality,
  type MusicTrackDto,
} from '@mediarr/shared';

/**
 * Persistence + serialization surface the music wanted list (issue #41)
 * needs — the music counterpart of the movies library store's wanted
 * reads (#37), deliberately minimal until the library UI (#42) lands and
 * grows the full artist/album/detail mappers there. `quality` and the
 * profile allow-lists are raw jsonb (@mediarr/db doesn't depend on
 * @mediarr/shared), so the shapes are validated here — a failure means
 * data corruption, never user error (same stance as the movies store).
 */

export interface MusicQualityProfileRow {
  id: string;
  name: string;
  isDefault: boolean;
  qualities: MusicQuality[];
  upgradeAllowed: boolean;
  createdAt: Date;
}

/** A tracked track joined to its artist's profile assignment (#41). */
export interface MusicTrackCandidateRow {
  id: string;
  albumId: string;
  discNumber: number;
  trackNumber: number | null;
  title: string | null;
  durationMs: number | null;
  isrc: string | null;
  mediaItemId: string | null;
  filePath: string | null;
  /** Raw jsonb quality slot; serialized via parseMusicFileQualityOrNull. */
  quality: unknown;
  /** The artist's assigned profile; null → the seeded default. */
  artistQualityProfileId: string | null;
}

export interface MusicLibraryStore {
  /** Every track row that has a file path — the wanted candidates. */
  listUpgradeCandidateTracks(): Promise<MusicTrackCandidateRow[]>;
  /** Every quality profile (#41); the allow-lists are validated here. */
  listQualityProfiles(): Promise<MusicQualityProfileRow[]>;
}

/**
 * Serializes the jsonb quality slot: a value that doesn't validate as
 * MUSIC_FILE_QUALITY is ungraded (null), never passed through as garbage —
 * the same never-guessed rule the movies store pins (#37).
 */
export function parseMusicFileQualityOrNull(value: unknown): MusicFileQuality | null {
  const graded = MUSIC_FILE_QUALITY.safeParse(value);
  return graded.success ? graded.data : null;
}

function parseStoredProfileQualities(id: string, value: unknown): MusicQuality[] {
  const parsed = z.array(MUSIC_QUALITY).safeParse(value);
  if (!parsed.success) {
    throw new Error(`Music quality profile ${id} has invalid stored qualities`);
  }
  return parsed.data;
}

export function toMusicTrackDto(row: MusicTrackCandidateRow): MusicTrackDto {
  return {
    id: row.id,
    albumId: row.albumId,
    discNumber: row.discNumber,
    trackNumber: row.trackNumber,
    title: row.title,
    durationMs: row.durationMs,
    isrc: row.isrc,
    mediaItemId: row.mediaItemId,
    filePath: row.filePath,
    quality: parseMusicFileQualityOrNull(row.quality),
  };
}

export function createMusicLibraryStore(db: MediarrDb): MusicLibraryStore {
  return {
    async listUpgradeCandidateTracks() {
      const rows = await db
        .select({
          id: schema.musicTracks.id,
          albumId: schema.musicTracks.albumId,
          discNumber: schema.musicTracks.discNumber,
          trackNumber: schema.musicTracks.trackNumber,
          title: schema.musicTracks.title,
          durationMs: schema.musicTracks.durationMs,
          isrc: schema.musicTracks.isrc,
          mediaItemId: schema.musicTracks.mediaItemId,
          filePath: schema.musicTracks.filePath,
          quality: schema.musicTracks.quality,
          artistQualityProfileId: schema.musicArtists.qualityProfileId,
        })
        .from(schema.musicTracks)
        .innerJoin(
          schema.musicAlbums,
          eq(schema.musicTracks.albumId, schema.musicAlbums.id),
        )
        .innerJoin(schema.musicArtists, eq(schema.musicAlbums.artistId, schema.musicArtists.id))
        .where(isNotNull(schema.musicTracks.filePath));
      // The candidate row type keeps filePath nullable (the DTO contract),
      // so the SQL filter's output is already type-honest — no cast.
      return rows;
    },

    async listQualityProfiles() {
      const rows = await db.select().from(schema.musicQualityProfiles);
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        isDefault: row.isDefault,
        qualities: parseStoredProfileQualities(row.id, row.qualities),
        upgradeAllowed: row.upgradeAllowed,
        createdAt: row.createdAt,
      }));
    },
  };
}