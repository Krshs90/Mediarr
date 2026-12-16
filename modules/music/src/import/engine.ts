import { parseMusicQuality, parseMusicTrackPath } from './filename.js';
import type { MusicAlbumRow, MusicArtistRow, MusicImportStore } from './store.js';

/**
 * Music library import engine (issue #160): turns synced media-server
 * audio items (walker details, issue #86) into music_artists /
 * music_albums / music_tracks rows. The hierarchy mirrors the TV engine's
 * series→season→episode attribution, with the music equivalents:
 * artist→album→track.
 *
 * Attribution order per item:
 *   1. provider ids — Jellyfin's MusicBrainz keys first (album-artist for
 *      artists, release-group/album for albums), matching the movies
 *      engine's Tmdb-first order;
 *   2. filename/directory parsing (#160): four-token "<artist> - <album> -
 *      <NN> - <title>" names and "<artist>/<album> (<year>)/" layouts
 *      recover what the walker doesn't report for music items;
 *   3. exact-title matching — a tie that survives the year breaks the
 *      item out as `ambiguous_title`, never guessed;
 *   4. create — as a last resort, with the server year or the parsed
 *      album-directory year (backfilled, counted separately).
 *
 * Numbering is server-first like TV's: the walker's episodeNumber IS the
 * track position (Jellyfin IndexNumber) and seasonNumber IS the disc
 * (ParentIndexNumber); filename parsing is the fallback. Track duration
 * comes from runTicks (100ns → ms). Items that can't be attributed are
 * reported with a static reason code, never silently dropped.
 *
 * Scope decisions (documented on #160): audio items drive the attribution —
 * musicalbum/musicartist container items carry no parent links the walker
 * captures, so v1 attributes from audio items alone. True audio-tag
 * (ID3/vorbis) reading is not part of this slice — path/filename parsing
 * covers the tracked libraries, matching the TV (#87) and movies (#144)
 * filename-only precedent. Quality stays null until #41 defines the music
 * quality shape.
 *
 * Container linking (issue #172): a second pass over the SAME sync's
 * musicartist/musicalbum rows — which do carry folder paths (verified
 * against a live Jellyfin 12.4) — links each tracked artist/album to its
 * container by longest path-prefix: the container whose folder is the
 * track file's deepest directory prefix IS the track's album (and its
 * parent artist's folder), so the link never depends on titles, which
 * diverge from container names on real libraries ("Crash Love" vs
 * "Crash Love (Japanese Edition)", case variants). Links are
 * set-when-null; the FK's set-null clears them when items go away.
 */

export type MusicUnparsedReason =
  | 'no_file'
  | 'no_artist'
  | 'no_album'
  | 'no_track_number'
  | 'ambiguous_title';

export interface MusicImportSummary {
  itemsScanned: number;
  artistsCreated: number;
  artistsMatched: number;
  albumsCreated: number;
  albumsMatched: number;
  /** Artists newly linked to their synced container item (issue #172). */
  artistsLinked: number;
  /** Albums newly linked to their synced container item (issue #172). */
  albumsLinked: number;
  /** Tracks written (upserted — re-imports refresh, never duplicate). */
  tracksWritten: number;
  /** Written tracks whose file extension graded a quality (issue #41). */
  tracksGraded: number;
  /** Created album rows whose year came from the path (server had none). */
  albumsYearFromPath: number;
  /** Static reason codes only — item ids, never paths or filenames. */
  unparsed: Array<{ itemId: string; reason: MusicUnparsedReason }>;
  /** Fraction of scanned items successfully attributed; null when nothing scanned. */
  parseSuccessRate: number | null;
}

/**
 * Jellyfin's MusicBrainz provider-id keys. Audio items in the tracked test
 * libraries sync with empty providerIds — the filename/directory fallbacks
 * do the attribution there — but provider-first matching must lead whenever
 * ids ARE present. (The container items DO carry them; #173 backfills the
 * tracked rows' MBIDs from those.)
 */
const ARTIST_MBID_KEYS = ['MusicBrainzAlbumArtistId'] as const;
const ALBUM_MBID_KEYS = ['MusicBrainzReleaseGroupId', 'MusicBrainzAlbumId'] as const;

/**
 * The container whose folder path is the track file's deepest directory
 * prefix (issue #172). The boundary character must be a separator, so
 * "/music/AFI" never claims "/music/AFI Discography/…". Ties on path
 * length resolve to the lexically smallest id — deterministic, never a
 * coin flip.
 */
export function longestPathContainer<T extends { id: string; filePath: string | null }>(
  filePath: string,
  containers: readonly T[],
): T | null {
  let best: T | null = null;
  for (const container of containers) {
    const path = container.filePath;
    if (path === null || !filePath.startsWith(path)) {
      continue;
    }
    const boundary = filePath.charAt(path.length);
    if (boundary !== '/' && boundary !== '\\') {
      continue;
    }
    if (best === null) {
      best = container;
      continue;
    }
    const bestPath = best.filePath ?? '';
    if (
      path.length > bestPath.length ||
      (path.length === bestPath.length && container.id < best.id)
    ) {
      best = container;
    }
  }
  return best;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function providerMbid(
  details: Record<string, unknown>,
  keys: ReadonlyArray<string>,
): string | null {
  const providerIds = details.providerIds;
  if (typeof providerIds !== 'object' || providerIds === null) {
    return null;
  }
  for (const key of keys) {
    // Fixed provider-key list above, never user input.
    // eslint-disable-next-line security/detect-object-injection
    const value = (providerIds as Record<string, unknown>)[key];
    const text = asString(value);
    if (text !== null) {
      return text;
    }
  }
  return null;
}

/** Walker runTicks (100ns) → milliseconds; anything else stays null. */
function durationFromTicks(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    return null;
  }
  return Math.round(value / 10_000);
}

export async function runMusicImport(store: MusicImportStore): Promise<MusicImportSummary> {
  const items = await store.listMusicAudioItems();
  // Issue #172: the sync's container rows are the artwork/media-item link
  // targets. Rows without a reported path can't participate — the prefix
  // match skips them.
  const containers = await store.listMusicContainerItems();
  const artistContainers = containers.filter((c) => c.contentType === 'musicartist');
  const albumContainers = containers.filter((c) => c.contentType === 'musicalbum');

  let artistsCreated = 0;
  let artistsMatched = 0;
  let albumsCreated = 0;
  let albumsMatched = 0;
  let artistsLinked = 0;
  let albumsLinked = 0;
  let tracksWritten = 0;
  let tracksGraded = 0;
  let albumsYearFromPath = 0;
  let attributed = 0;
  const unparsed: MusicImportSummary['unparsed'] = [];
  // One link attempt per row per run: the set-when-null store turns repeat
  // imports into no-ops, and the counters only count links THIS run wrote.
  const artistLinkAttempted = new Set<string>();
  const albumLinkAttempted = new Set<string>();

  // Lookahead caches keep re-imports of the same artist/album to one query;
  // they are updated after a create so later items with the same identity
  // in one run match instead of duplicating.
  const artistByMbid = new Map<string, MusicArtistRow | null>();
  const artistByName = new Map<string, MusicArtistRow | null>();
  const albumByReleaseGroup = new Map<string, MusicAlbumRow | null>();
  const albumsByTitle = new Map<string, MusicAlbumRow[]>();

  for (const item of items) {
    const details = item.details ?? {};

    const filePath = asString(details.filePath);
    if (filePath === null) {
      unparsed.push({ itemId: item.id, reason: 'no_file' });
      continue;
    }
    const parsed = parseMusicTrackPath(filePath);

    // Numbering: server-reported data wins (walker contract: IndexNumber
    // → episodeNumber, ParentIndexNumber → seasonNumber); the filename is
    // the fallback. A null track number can't form an upsert key, so the
    // item is reported — never guessed.
    const walkerTrack = typeof details.episodeNumber === 'number' ? details.episodeNumber : null;
    const discNumber = typeof details.seasonNumber === 'number' ? details.seasonNumber : 1;
    const trackNumber = walkerTrack ?? parsed.trackNumber;
    if (trackNumber === null) {
      unparsed.push({ itemId: item.id, reason: 'no_track_number' });
      continue;
    }

    // Artist: provider MBID first, exact name second, create as last
    // resort. A provider id without any recoverable name can't create a
    // row (name is not-null) — it reports `no_artist` instead of guessing.
    const artistMbid = providerMbid(details, ARTIST_MBID_KEYS);
    const artistName = parsed.artist;
    let artist: MusicArtistRow | null = null;
    if (artistMbid !== null) {
      if (!artistByMbid.has(artistMbid)) {
        artistByMbid.set(artistMbid, await store.findArtistByMbid(artistMbid));
      }
      artist = artistByMbid.get(artistMbid) ?? null;
    }
    if (artist === null && artistName !== null) {
      if (!artistByName.has(artistName)) {
        artistByName.set(artistName, await store.findArtistByName(artistName));
      }
      artist = artistByName.get(artistName) ?? null;
    }
    if (artist === null) {
      if (artistName === null) {
        unparsed.push({ itemId: item.id, reason: 'no_artist' });
        continue;
      }
      artist = await store.createArtist({ name: artistName, artistMbid });
      artistsCreated += 1;
      artistByName.set(artistName, artist);
      if (artistMbid !== null) {
        artistByMbid.set(artistMbid, artist);
      }
    } else {
      artistsMatched += 1;
    }

    // Album: provider release-group MBID first, then exact (artist, title);
    // editions share artist+title, so a surviving tie is `ambiguous_title`
    // with the known year breaking it — matching is never a coin flip.
    const releaseGroupId = providerMbid(details, ALBUM_MBID_KEYS);
    const albumTitle = parsed.album;
    let album: MusicAlbumRow | null = null;
    let titleCandidates: MusicAlbumRow[] = [];
    if (releaseGroupId !== null) {
      if (!albumByReleaseGroup.has(releaseGroupId)) {
        albumByReleaseGroup.set(
          releaseGroupId,
          await store.findAlbumByReleaseGroupId(releaseGroupId),
        );
      }
      album = albumByReleaseGroup.get(releaseGroupId) ?? null;
    }
    if (album === null && albumTitle !== null) {
      const titleKey = `${artist.id}:${albumTitle}`;
      if (!albumsByTitle.has(titleKey)) {
        albumsByTitle.set(titleKey, await store.findAlbumsByTitle(artist.id, albumTitle));
      }
      titleCandidates = albumsByTitle.get(titleKey) ?? [];
      if (titleCandidates.length === 1) {
        album = titleCandidates[0] ?? null;
      } else if (titleCandidates.length > 1) {
        // Server year wins; the parsed album-directory year only backfills.
        const year = item.year ?? parsed.albumYear;
        const withYear =
          year === null
            ? []
            : titleCandidates.filter((candidate) => candidate.year === year);
        if (withYear.length === 1) {
          album = withYear[0] ?? null;
        } else {
          unparsed.push({ itemId: item.id, reason: 'ambiguous_title' });
          continue;
        }
      }
    }
    if (album === null) {
      if (albumTitle === null) {
        unparsed.push({ itemId: item.id, reason: 'no_album' });
        continue;
      }
      const year = item.year ?? parsed.albumYear;
      album = await store.createAlbum({
        artistId: artist.id,
        title: albumTitle,
        year,
        releaseGroupId,
      });
      albumsCreated += 1;
      if (item.year === null && parsed.albumYear !== null) {
        albumsYearFromPath += 1;
      }
      albumsByTitle.set(`${artist.id}:${albumTitle}`, [...titleCandidates, album]);
      if (releaseGroupId !== null) {
        albumByReleaseGroup.set(releaseGroupId, album);
      }
    } else {
      albumsMatched += 1;
    }

    // Quality (issue #41): the extension maps to the shared format
    // vocabulary; an unparseable extension stays null — never guessed.
    const quality = parseMusicQuality(filePath);

    // Container linking (issue #172): the deepest folder prefix of the
    // track file IS its album container; the same path also prefixes the
    // artist's container. Linked regardless of the item having an image —
    // the artwork DTO only emits URLs for items that carry one.
    const albumContainer = longestPathContainer(filePath, albumContainers);
    if (albumContainer !== null && !albumLinkAttempted.has(album.id)) {
      albumLinkAttempted.add(album.id);
      if (await store.linkAlbumMediaItem(album.id, albumContainer.id)) {
        albumsLinked += 1;
      }
    }
    const artistContainer = longestPathContainer(filePath, artistContainers);
    if (artistContainer !== null && !artistLinkAttempted.has(artist.id)) {
      artistLinkAttempted.add(artist.id);
      if (await store.linkArtistMediaItem(artist.id, artistContainer.id)) {
        artistsLinked += 1;
      }
    }

    await store.upsertTrack({
      albumId: album.id,
      discNumber,
      trackNumber,
      title: item.title,
      durationMs: durationFromTicks(details.runTicks),
      quality,
      mediaItemId: item.id,
      filePath,
    });
    tracksWritten += 1;
    if (quality !== null) {
      tracksGraded += 1;
    }
    attributed += 1;
  }

  return {
    itemsScanned: items.length,
    artistsCreated,
    artistsMatched,
    albumsCreated,
    albumsMatched,
    artistsLinked,
    albumsLinked,
    tracksWritten,
    tracksGraded,
    albumsYearFromPath,
    unparsed,
    parseSuccessRate:
      items.length === 0 ? null : Math.round((attributed / items.length) * 1000) / 1000,
  };
}

