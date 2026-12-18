import { asc, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type MediarrDb } from '@mediarr/db';
import {
  MUSIC_FILE_QUALITY,
  MUSIC_QUALITY,
  mediaItemArtworkPath,
  type MusicAlbumDto,
  type MusicArtistDto,
  type MusicFileQuality,
  type MusicQuality,
  type MusicTrackDto,
  type MusicWantedTrackDto,
} from '@mediarr/shared';

/**
 * Persistence + serialization surface the music module's reads need — the
 * wanted list (issue #41) and the library grid/detail views (issue #42),
 * the music counterpart of the movies library store (#36–#38). `quality`
 * and the profile allow-lists are raw jsonb (@mediarr/db doesn't depend on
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
  /** Hierarchy context for the wanted rows (#42) — names, never ids. */
  artistName: string;
  albumTitle: string;
}

/** A track row inside an album detail (#42): no profile/artist joins. */
export type MusicAlbumTrackRow = Omit<MusicTrackCandidateRow, 'artistQualityProfileId' | 'artistName' | 'albumTitle'>;

/** An artist row in full MUSIC_ARTIST_DTO shape (#42 library views). */
export interface MusicArtistLibraryRow {
  id: string;
  artistMbid: string | null;
  name: string;
  sortName: string | null;
  monitored: boolean;
  path: string | null;
  qualityProfileId: string | null;
  /** Synced media-server item this artist is linked to (issue #172). */
  mediaItemId: string | null;
  /**
   * The linked item's Jellyfin/Plex primary-image tag, joined for the
   * artwork decision (#172): a link WITHOUT a thumb emits no artworkUrl.
   */
  mediaItemThumbKey: string | null;
  createdAt: Date;
}

/** An album row in full MUSIC_ALBUM_DTO shape (#42 library views). */
export interface MusicAlbumLibraryRow {
  id: string;
  artistId: string;
  title: string;
  releaseMbid: string | null;
  releaseGroupId: string | null;
  year: number | null;
  monitored: boolean;
  mediaItemId: string | null;
  /** The linked item's primary-image tag; see MusicArtistLibraryRow (#172). */
  mediaItemThumbKey: string | null;
  /** Raw jsonb quality slot; albums carry no grade of their own (v1). */
  quality: unknown;
  createdAt: Date;
}

export interface MusicLibraryStore {
  /** Every track row that has a file path — the wanted candidates. */
  listUpgradeCandidateTracks(): Promise<MusicTrackCandidateRow[]>;
  /** Every quality profile (#41); the allow-lists are validated here. */
  listQualityProfiles(): Promise<MusicQualityProfileRow[]>;
  /** Every artist, name order — the library grid (#42). */
  listArtists(): Promise<MusicArtistLibraryRow[]>;
  /**
   * One artist with its albums (#42 detail); null when the artist is
   * absent. Albums year-order with unknown years last (Postgres asc
   * default), title breaks ties.
   */
  getArtistWithAlbums(artistId: string): Promise<{
    artist: MusicArtistLibraryRow;
    albums: MusicAlbumLibraryRow[];
  } | null>;
  /** One album with its tracks (#42 detail); null when the album is absent. */
  getAlbumWithTracks(albumId: string): Promise<{
    album: MusicAlbumLibraryRow;
    tracks: MusicAlbumTrackRow[];
  } | null>;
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

export function toMusicTrackDto(row: MusicAlbumTrackRow): MusicTrackDto {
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

/** Wanted rows carry the hierarchy context (#42); the track fields pass through. */
export function toMusicWantedTrackDto(row: MusicTrackCandidateRow): MusicWantedTrackDto {
  return {
    ...toMusicTrackDto(row),
    artistName: row.artistName,
    albumTitle: row.albumTitle,
  };
}

/**
 * The artwork decision (issue #172), server-computed like every other
 * derived display field (#112): a URL only when the row is linked to a
 * synced item AND that item carries a primary image — a link without a
 * thumb must not produce a URL the proxy would 404.
 */
function artworkUrlFor(mediaItemId: string | null, thumbKey: string | null): string | null {
  return mediaItemId !== null && thumbKey !== null
    ? mediaItemArtworkPath(mediaItemId)
    : null;
}

export function toMusicArtistDto(row: MusicArtistLibraryRow): MusicArtistDto {
  return {
    id: row.id,
    artistMbid: row.artistMbid,
    name: row.name,
    sortName: row.sortName,
    monitored: row.monitored,
    path: row.path,
    qualityProfileId: row.qualityProfileId,
    artworkUrl: artworkUrlFor(row.mediaItemId, row.mediaItemThumbKey),
    createdAt: row.createdAt.toISOString(),
  };
}

export function toMusicAlbumDto(row: MusicAlbumLibraryRow): MusicAlbumDto {
  return {
    id: row.id,
    artistId: row.artistId,
    title: row.title,
    releaseMbid: row.releaseMbid,
    releaseGroupId: row.releaseGroupId,
    year: row.year,
    monitored: row.monitored,
    mediaItemId: row.mediaItemId,
    artworkUrl: artworkUrlFor(row.mediaItemId, row.mediaItemThumbKey),
    quality: parseMusicFileQualityOrNull(row.quality),
    createdAt: row.createdAt.toISOString(),
  };
}

const ARTIST_COLUMNS = {
  id: schema.musicArtists.id,
  artistMbid: schema.musicArtists.artistMbid,
  name: schema.musicArtists.name,
  sortName: schema.musicArtists.sortName,
  monitored: schema.musicArtists.monitored,
  path: schema.musicArtists.path,
  qualityProfileId: schema.musicArtists.qualityProfileId,
  mediaItemId: schema.musicArtists.mediaItemId,
  createdAt: schema.musicArtists.createdAt,
} as const;

const ALBUM_COLUMNS = {
  id: schema.musicAlbums.id,
  artistId: schema.musicAlbums.artistId,
  title: schema.musicAlbums.title,
  releaseMbid: schema.musicAlbums.releaseMbid,
  releaseGroupId: schema.musicAlbums.releaseGroupId,
  year: schema.musicAlbums.year,
  monitored: schema.musicAlbums.monitored,
  mediaItemId: schema.musicAlbums.mediaItemId,
  quality: schema.musicAlbums.quality,
  createdAt: schema.musicAlbums.createdAt,
} as const;

const TRACK_COLUMNS = {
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
} as const;

export function createMusicLibraryStore(db: MediarrDb): MusicLibraryStore {
  return {
    async listUpgradeCandidateTracks() {
      const rows = await db
        .select({
          ...TRACK_COLUMNS,
          artistQualityProfileId: schema.musicArtists.qualityProfileId,
          // Hierarchy context (#42): the wanted rows render artist/album
          // names — track titles are nullable and meaningless alone.
          artistName: schema.musicArtists.name,
          albumTitle: schema.musicAlbums.title,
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
      const rows = await db
        .select()
        .from(schema.qualityProfiles)
        .where(eq(schema.qualityProfiles.module, 'music'));
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        isDefault: row.isDefault,
        qualities: parseStoredProfileQualities(row.id, row.qualities),
        upgradeAllowed: row.upgradeAllowed,
        createdAt: row.createdAt,
      }));
    },

    async listArtists() {
      // Name order matches the movies grid (#38); the web UI owns any
      // further display ordering. The left join feeds the artwork decision
      // (#172) — an unlinked artist simply joins to nothing.
      return db
        .select({ ...ARTIST_COLUMNS, mediaItemThumbKey: schema.mediaItems.thumbKey })
        .from(schema.musicArtists)
        .leftJoin(schema.mediaItems, eq(schema.musicArtists.mediaItemId, schema.mediaItems.id))
        .orderBy(asc(schema.musicArtists.name));
    },

    async getArtistWithAlbums(artistId) {
      const [artist] = await db
        .select({ ...ARTIST_COLUMNS, mediaItemThumbKey: schema.mediaItems.thumbKey })
        .from(schema.musicArtists)
        .leftJoin(schema.mediaItems, eq(schema.musicArtists.mediaItemId, schema.mediaItems.id))
        .where(eq(schema.musicArtists.id, artistId))
        .limit(1);
      if (artist === undefined) {
        return null;
      }
      // Year order with unknown years last (Postgres asc default); the
      // web UI owns any further display ordering.
      const albums = await db
        .select({ ...ALBUM_COLUMNS, mediaItemThumbKey: schema.mediaItems.thumbKey })
        .from(schema.musicAlbums)
        .leftJoin(schema.mediaItems, eq(schema.musicAlbums.mediaItemId, schema.mediaItems.id))
        .where(eq(schema.musicAlbums.artistId, artistId))
        .orderBy(asc(schema.musicAlbums.year), asc(schema.musicAlbums.title));
      return { artist, albums };
    },

    async getAlbumWithTracks(albumId) {
      const [album] = await db
        .select({ ...ALBUM_COLUMNS, mediaItemThumbKey: schema.mediaItems.thumbKey })
        .from(schema.musicAlbums)
        .leftJoin(schema.mediaItems, eq(schema.musicAlbums.mediaItemId, schema.mediaItems.id))
        .where(eq(schema.musicAlbums.id, albumId))
        .limit(1);
      if (album === undefined) {
        return null;
      }
      // Track order is the physical one: disc, then position; null track
      // numbers sort last within their disc (Postgres asc default).
      const tracks = await db
        .select(TRACK_COLUMNS)
        .from(schema.musicTracks)
        .where(eq(schema.musicTracks.albumId, albumId))
        .orderBy(asc(schema.musicTracks.discNumber), asc(schema.musicTracks.trackNumber));
      return { album, tracks };
    },
  };
}