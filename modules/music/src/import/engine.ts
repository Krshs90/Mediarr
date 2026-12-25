import {
  indexLooseTrackNumbers,
  musicFolderKey,
  parseMusicQuality,
  parseMusicTrackPath,
  type MusicPathParse,
} from './filename.js';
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
 *
 * MBID backfill (issue #173): the same container pass reads the
 * containers' provider ids and backfills music_artists.artist_mbid /
 * music_albums.release_group_id when null — in real libraries the ids
 * live on the containers, never on the audio items. Set-when-null (a
 * user-confirmed or already-matched id is never overwritten), one
 * provider key per column, and a container id another row already holds
 * is skipped rather than written into the unique artist_mbid index.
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
  /** Artists whose null artist_mbid was backfilled from their container (issue #173). */
  artistsMbidBackfilled: number;
  /** Albums whose null release_group_id was backfilled from their container (issue #173). */
  albumsMbidBackfilled: number;
  /** Tracks written (upserted — re-imports refresh, never duplicate). */
  tracksWritten: number;
  /** Written tracks whose file extension graded a quality (issue #41). */
  tracksGraded: number;
  /** Stale track rows a move/renumber left behind and removed (#293). */
  staleTracksRemoved: number;
  /** Albums that stale-track removal emptied and the run pruned (#293). */
  albumsPruned: number;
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
/** The two halves of ALBUM_MBID_KEYS: different MBID entities, only comparable to their own kind. */
const RELEASE_GROUP_MBID_KEYS = ['MusicBrainzReleaseGroupId'] as const;
const RELEASE_MBID_KEYS = ['MusicBrainzAlbumId'] as const;

/**
 * Provider-id keys on the CONTAINER items (issue #173), verified against
 * the live Jellyfin 12.4 stack 2026-12-20: artist containers carry
 * `MusicBrainzArtist`, album containers `MusicBrainzReleaseGroup` (the
 * AudioDb keys they also carry have no column to land in). Jellyfin 12.x
 * reports these WITHOUT the `Id` suffix the audio-side constants above
 * use — moot for attribution (audio items in the tracked libraries carry
 * no provider ids at all), flagged as a follow-up if that ever changes.
 * One key per column on purpose: `MusicBrainzAlbum` (the release-level
 * id) is a different MBID entity and is never guessed into
 * release_group_id.
 */
const ARTIST_CONTAINER_MBID_KEYS = ['MusicBrainzArtist'] as const;
const ALBUM_CONTAINER_MBID_KEYS = ['MusicBrainzReleaseGroup'] as const;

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
  providerIds: unknown,
  keys: ReadonlyArray<string>,
): string | null {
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

/** Largest value music_tracks.duration_ms (a Postgres integer) can hold. */
const MAX_DURATION_MS = 2_147_483_647;

/**
 * Walker runTicks (100ns) → milliseconds; anything else stays null. So does
 * a corrupt runtime too large for the column: writing it would throw and
 * abort the whole import over one bad file.
 */
function durationFromTicks(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    return null;
  }
  const durationMs = Math.round(value / 10_000);
  return durationMs <= MAX_DURATION_MS ? durationMs : null;
}

/**
 * Identifies the album folder a track sits in. Artist and album are part of
 * the key because a flat folder can hold several albums. The discs of one
 * album share a key: "The Wall/CD1" and "The Wall/CD2" are one folder here.
 */
function albumFolderKey(filePath: string, parsed: MusicPathParse): string {
  const folder = musicFolderKey(filePath);
  const albumFolder = parsed.discNumber === null ? folder : musicFolderKey(folder);
  return JSON.stringify([albumFolder, parsed.artist, parsed.album]);
}

/**
 * Whether the item's release group contradicts the row's. A row may hold a
 * release MBID instead (the ALBUM_MBID_KEYS fallback), so the item's own
 * release MBID counts as agreement, and an item with only a release MBID
 * can't contradict anything.
 */
function releaseGroupsConflict(providerIds: unknown, row: MusicAlbumRow): boolean {
  const releaseGroupId = providerMbid(providerIds, RELEASE_GROUP_MBID_KEYS);
  return (
    releaseGroupId !== null &&
    row.releaseGroupId !== null &&
    row.releaseGroupId !== releaseGroupId &&
    row.releaseGroupId !== providerMbid(providerIds, RELEASE_MBID_KEYS)
  );
}

export async function runMusicImport(store: MusicImportStore): Promise<MusicImportSummary> {
  const items = await store.listMusicAudioItems();
  // Issue #172: the sync's container rows are the artwork/media-item link
  // targets. Rows without a reported path can't participate — the prefix
  // match skips them.
  const containers = await store.listMusicContainerItems();
  const artistContainers = containers.filter((c) => c.contentType === 'musicartist');
  const albumContainers = containers.filter((c) => c.contentType === 'musicalbum');
  // Tells "10 Airbag" from "99 Problems" by the other files of the folder.
  const looseNumbers = indexLooseTrackNumbers(
    items.flatMap((item) => asString(item.details?.filePath) ?? []),
  );

  // No releaseFolder: in a library the parent folder is the artist.
  const parsePath = (
    filePath: string,
    libraryRoots: readonly string[] | undefined,
  ): MusicPathParse =>
    parseMusicTrackPath(filePath, {
      folderNumbers: looseNumbers.get(musicFolderKey(filePath)),
      libraryRoots,
    });

  // Every year an album folder is known by: its "(YYYY)" suffix and its
  // tracks' server years. Track years are per song, so a compilation carries
  // many and a reissue disagrees with its folder; the album row's year came
  // from one of them. Only a row year the folder never mentions is another
  // album's (#276).
  const folderYears = new Map<string, Set<number>>();
  for (const item of items) {
    const filePath = asString(item.details?.filePath);
    if (filePath === null) {
      continue;
    }
    const parsed = parsePath(filePath, item.libraryRoots);
    const key = albumFolderKey(filePath, parsed);
    const years = folderYears.get(key) ?? new Set<number>();
    for (const year of [parsed.albumYear, item.year]) {
      if (year !== null) {
        years.add(year);
      }
    }
    folderYears.set(key, years);
  }

  let artistsCreated = 0;
  let artistsMatched = 0;
  let albumsCreated = 0;
  let albumsMatched = 0;
  let artistsLinked = 0;
  let albumsLinked = 0;
  let artistsMbidBackfilled = 0;
  let albumsMbidBackfilled = 0;
  let tracksWritten = 0;
  let tracksGraded = 0;
  let staleTracksRemoved = 0;
  // #293: albums that lost a stale track — pruned after the loop if empty.
  const staleTrackAlbums = new Set<string>();
  let albumsYearFromPath = 0;
  let attributed = 0;
  const unparsed: MusicImportSummary['unparsed'] = [];
  // One link/backfill attempt per row per run: the set-when-null store
  // turns repeat imports into no-ops, and the counters only count what
  // THIS run wrote.
  const artistLinkAttempted = new Set<string>();
  const albumLinkAttempted = new Set<string>();
  const artistMbidAttempted = new Set<string>();
  const albumMbidAttempted = new Set<string>();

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
    const parsed = parsePath(filePath, item.libraryRoots);

    // Numbering: server-reported data wins (walker contract: IndexNumber
    // → episodeNumber, ParentIndexNumber → seasonNumber); the filename is
    // the fallback. A null track number can't form an upsert key, so the
    // item is reported — never guessed.
    const walkerTrack = typeof details.episodeNumber === 'number' ? details.episodeNumber : null;
    const discNumber =
      typeof details.seasonNumber === 'number' ? details.seasonNumber : (parsed.discNumber ?? 1);
    const trackNumber = walkerTrack ?? parsed.trackNumber;
    if (trackNumber === null) {
      unparsed.push({ itemId: item.id, reason: 'no_track_number' });
      continue;
    }

    // Artist: provider MBID first, exact name second, create as last
    // resort. A provider id without any recoverable name can't create a
    // row (name is not-null) — it reports `no_artist` instead of guessing.
    const artistMbid = providerMbid(details.providerIds, ARTIST_MBID_KEYS);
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
    const releaseGroupId = providerMbid(details.providerIds, ALBUM_MBID_KEYS);
    const albumContainer = longestPathContainer(filePath, albumContainers);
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
      const years = folderYears.get(albumFolderKey(filePath, parsed)) ?? new Set<number>();
      if (titleCandidates.length === 1) {
        const candidate = titleCandidates[0] ?? null;
        // A lone title match is not proof of identity when both sides carry
        // a year or release-group MBID and they disagree (#276) — unless the
        // row is already linked to the folder this track sits in.
        const linked =
          candidate !== null &&
          albumContainer !== null &&
          candidate.mediaItemId === albumContainer.id;
        const yearsConflict =
          candidate !== null &&
          candidate.year !== null &&
          years.size > 0 &&
          !years.has(candidate.year);
        if (
          candidate !== null &&
          (linked || (!yearsConflict && !releaseGroupsConflict(details.providerIds, candidate)))
        ) {
          album = candidate;
        }
      } else if (titleCandidates.length > 1) {
        // The folder's years narrow the tie first; when several candidates
        // fit, the album-directory year decides, then this track's own.
        const inFolder = titleCandidates.filter(
          (candidate) => candidate.year !== null && years.has(candidate.year),
        );
        const tieYears = [parsed.albumYear, item.year].filter((year) => year !== null);
        album =
          [inFolder, ...tieYears.map((year) => inFolder.filter((row) => row.year === year))].find(
            (matches) => matches.length === 1,
          )?.[0] ?? null;
        if (album === null) {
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

    // Container pass (issues #172 + #173): the deepest folder prefix of
    // the track file IS its album container; the same path also prefixes
    // the artist's container. Linked regardless of the item having an
    // image — the artwork DTO only emits URLs for items that carry one.
    // The MBID backfill is deliberately INDEPENDENT of the link write:
    // rows #172 linked in an earlier import still get their null MBIDs
    // filled here.
    if (albumContainer !== null) {
      if (!albumLinkAttempted.has(album.id)) {
        albumLinkAttempted.add(album.id);
        if (await store.linkAlbumMediaItem(album.id, albumContainer.id)) {
          albumsLinked += 1;
        }
      }
      if (!albumMbidAttempted.has(album.id)) {
        albumMbidAttempted.add(album.id);
        const containerReleaseGroupId = providerMbid(
          albumContainer.providerIds,
          ALBUM_CONTAINER_MBID_KEYS,
        );
        if (
          containerReleaseGroupId !== null &&
          (await store.backfillAlbumReleaseGroupId(album.id, containerReleaseGroupId))
        ) {
          albumsMbidBackfilled += 1;
          // Keep the title cache fresh, or a later same-titled item would
          // compare against the null id this row no longer has.
          const backfilled: MusicAlbumRow = { ...album, releaseGroupId: containerReleaseGroupId };
          const titleKey = `${backfilled.artistId}:${backfilled.title}`;
          const cached = albumsByTitle.get(titleKey);
          if (cached !== undefined) {
            albumsByTitle.set(
              titleKey,
              cached.map((row) => (row.id === backfilled.id ? backfilled : row)),
            );
          }
        }
      }
    }
    const artistContainer = longestPathContainer(filePath, artistContainers);
    if (artistContainer !== null) {
      if (!artistLinkAttempted.has(artist.id)) {
        artistLinkAttempted.add(artist.id);
        if (await store.linkArtistMediaItem(artist.id, artistContainer.id)) {
          artistsLinked += 1;
        }
      }
      if (!artistMbidAttempted.has(artist.id)) {
        artistMbidAttempted.add(artist.id);
        const containerArtistMbid = providerMbid(
          artistContainer.providerIds,
          ARTIST_CONTAINER_MBID_KEYS,
        );
        if (containerArtistMbid !== null) {
          if (!artistByMbid.has(containerArtistMbid)) {
            artistByMbid.set(
              containerArtistMbid,
              await store.findArtistByMbid(containerArtistMbid),
            );
          }
          const holder = artistByMbid.get(containerArtistMbid) ?? null;
          // artist_mbid is UNIQUE: an id another row already holds is not
          // ours to write — skipping keeps the index intact instead of
          // crashing the run (never guess, never collide).
          if (holder === null || holder.id === artist.id) {
            if (await store.backfillArtistMbid(artist.id, containerArtistMbid)) {
              artistsMbidBackfilled += 1;
              artistByMbid.set(containerArtistMbid, artist);
            }
          }
        }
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
    // #293: a moved or renumbered track upserts under its new tuple; the
    // item's row at the old tuple (if any) no longer matches and goes —
    // one file owns one row. Tuple-keyed upserts make swaps and re-adds
    // converge on their own; this removes only the leftovers.
    const staleAlbumIds = await store.deleteStaleTracksForItem(
      item.id,
      album.id,
      discNumber,
      trackNumber,
    );
    staleTracksRemoved += staleAlbumIds.length;
    for (const albumId of staleAlbumIds) {
      staleTrackAlbums.add(albumId);
    }
    attributed += 1;
  }

  // #293: an album whose last track moved away would read as missing and be
  // downloaded again. After the loop, so an album a later item re-fills
  // survives.
  let albumsPruned = 0;
  for (const albumId of staleTrackAlbums) {
    if (await store.deleteAlbumIfEmpty(albumId)) {
      albumsPruned += 1;
    }
  }

  return {
    itemsScanned: items.length,
    artistsCreated,
    artistsMatched,
    albumsCreated,
    albumsMatched,
    artistsLinked,
    albumsLinked,
    artistsMbidBackfilled,
    albumsMbidBackfilled,
    tracksWritten,
    tracksGraded,
    staleTracksRemoved,
    albumsPruned,
    albumsYearFromPath,
    unparsed,
    parseSuccessRate:
      items.length === 0 ? null : Math.round((attributed / items.length) * 1000) / 1000,
  };
}

