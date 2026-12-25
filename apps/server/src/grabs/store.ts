import { and, asc, desc, eq, exists, gte, inArray, isNotNull, isNull, ne, notExists, or } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { GrabStatus, RootFolderModule } from '@mediarr/shared';
import type { BookGrabScope, MusicGrabScope } from '../download-import/attribution.js';
import { LOCAL_FAILURE_REASONS, type SentGrab } from '../download-import/failures.js';

/**
 * How long a successful import shields its item from the wanted sweeps
 * (#294). The import pipeline triggers media-server scans and a delayed
 * re-sync, but a server that is down or slow leaves the item looking
 * missing after the search cooldown expires — without the shield the sweep
 * would grab it a second time. The window matches the daily sync cadence:
 * by the time it expires, the catch-up has had a full day to land.
 */
export const RECENT_IMPORT_GRAB_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Persistence surface for grab records (#29, movie scope #145, music
 * scope #161, book scope #176) — one row per release pushed to a download
 * client, plus the episode scope the wanted-episode sweep records. Each
 * module's scope lives in its own column (TV: `seriesId`, movies:
 * `movieId`, music: `albumId`, books: `bookId`); a movie, music or book
 * grab's in-flight dedupe reads the row's own column, so no mapping table
 * grows for them.
 * Same test seam as every other store: the grab service and the import
 * sweep run against a fake without a live Postgres.
 */
export interface DownloadGrabRow {
  id: string;
  moduleId: RootFolderModule;
  seriesId: string | null;
  movieId: string | null;
  albumId: string | null;
  bookId: string | null;
  title: string;
  downloadUrl: string;
  guid: string | null;
  size: number | null;
  seeders: number | null;
  category: number | null;
  clientId: string;
  torrentId: string | null;
  status: GrabStatus;
  /** Static import-reason code once the sweep stamps a failure; null otherwise. */
  reason: string | null;
  rootFolderId: string | null;
  createdAt: Date;
}

export interface DownloadGrabRowWithClient extends DownloadGrabRow {
  clientName: string;
}

export interface DownloadGrabNewRow {
  moduleId: RootFolderModule;
  seriesId: string | null;
  movieId: string | null;
  albumId: string | null;
  bookId: string | null;
  title: string;
  downloadUrl: string;
  guid: string | null;
  size: number | null;
  seeders: number | null;
  category: number | null;
  clientId: string;
  torrentId: string | null;
  status: GrabStatus;
  reason: string | null;
  rootFolderId: string | null;
}

/** A guid's latest grab, as far as the wanted sweeps' dedupe needs it. */
export type GrabVerdict = Pick<DownloadGrabRow, 'status' | 'reason' | 'createdAt'>;

export interface DownloadGrabStore {
  /**
   * Records a grab and its episode scope (the wanted sweep's in-flight
   * markers) atomically — a grab without its scope would be re-searched.
   * Episodes deleted since the caller read them are left out of the scope:
   * the torrent is already with the client, so the grab must be recorded.
   */
  insert(row: DownloadGrabNewRow, episodeIds: string[]): Promise<DownloadGrabRow>;
  /** Newest first — the per-series history surface. */
  listBySeries(seriesId: string, limit: number): Promise<DownloadGrabRowWithClient[]>;
  /** The latest grab for a client+torrent — the import sweep's attribution and root-folder override lookup. */
  findByTorrent(clientId: string, torrentId: string): Promise<DownloadGrabRow | null>;
  /**
   * The tracked names of the album a music grab recorded (#280) — the
   * attribution authority for its download's placement. Null when the
   * album row is gone.
   */
  findAlbumScope(albumId: string): Promise<MusicGrabScope | null>;
  /**
   * The tracked names of the book a book grab recorded (#280) — the same
   * authority rule as the album. Null when the book row is gone.
   */
  findBookScope(bookId: string): Promise<BookGrabScope | null>;
  /**
   * Stamps the sweep's outcome onto the torrent's grabs; returns how many
   * rows changed. A failed grab takes the verdict of a later retry; an
   * imported one is final, so re-runs are idempotent.
   */
  stampStatusByTorrent(
    clientId: string,
    torrentId: string,
    status: 'imported' | 'failed',
    reason: string | null,
  ): Promise<number>;
  /** Links a `sent` grab to the id its client lists the torrent under. */
  setTorrentId(id: string, torrentId: string): Promise<void>;
  /** `sent` grabs of a client — the stale-grab expiry's input (#281). */
  listSent(clientId: string): Promise<SentGrab[]>;
  /**
   * Fails the given `sent` grabs with a static expiry reason (#281) —
   * their torrent left the client or never completed. Returns how many
   * rows changed; a grab a racing sweep already stamped is left alone.
   */
  expireSentGrabs(ids: string[], reason: string): Promise<number>;
  /**
   * Which of the given grabs block no search: their item already has its
   * files, by the same rules the wanted lists use, or (a manual TV grab)
   * they name no episode. The expiry leaves these alone when it cannot
   * tell what became of their torrent.
   */
  grabsWithFiledItem(ids: string[]): Promise<Set<string>>;
  /**
   * Existing grabs by guid (the wanted sweep's dedupe): maps each guid to
   * its latest grab's verdict. Guids with no grab are absent from the map.
   */
  grabsByGuids(moduleId: RootFolderModule, guids: string[]): Promise<Map<string, GrabVerdict>>;
  /** Episode ids with an in-flight grab (`sent`, or failed locally) — the wanted sweep's dedupe. */
  inFlightEpisodeIds(): Promise<Set<string>>;
  /** Newest first — the per-movie history surface (#145). */
  listByMovie(movieId: string, limit: number): Promise<DownloadGrabRowWithClient[]>;
  /** Movie ids with an in-flight grab (`sent`, or failed locally) — the wanted sweep's dedupe (#145). */
  inFlightMovieIds(): Promise<Set<string>>;
  /** Newest first — the per-album history surface (#161). */
  listByAlbum(albumId: string, limit: number): Promise<DownloadGrabRowWithClient[]>;
  /** Album ids with an in-flight grab (`sent`, or failed locally) — the wanted sweep's dedupe (#161). */
  inFlightAlbumIds(): Promise<Set<string>>;
  /** Newest first — the per-book history surface (#176). */
  listByBook(bookId: string, limit: number): Promise<DownloadGrabRowWithClient[]>;
  /** Book ids with an in-flight grab (`sent`, or failed locally) — the wanted sweep's dedupe (#176). */
  inFlightBookIds(): Promise<Set<string>>;
  /**
   * Item ids shielded from the wanted sweeps by a recent successful import
   * (#294): those whose grab was stamped `imported` within the shield
   * window, however long the download itself took. The files are in the library, but the media server may not have
   * scanned them yet, so the item still looks missing — the sweeps must not
   * grab it a second time until the shield expires.
   */
  recentlyImportedEpisodeIds(since: Date): Promise<Set<string>>;
  recentlyImportedMovieIds(since: Date): Promise<Set<string>>;
  recentlyImportedAlbumIds(since: Date): Promise<Set<string>>;
  recentlyImportedBookIds(since: Date): Promise<Set<string>>;
}

export function createDownloadGrabStore(db: MediarrDb): DownloadGrabStore {
  const grabs = schema.downloadGrabs;
  const grabEpisodes = schema.downloadGrabEpisodes;
  // What keeps auto-search off an item: a grab still on its way, or one
  // that arrived and failed on this side — another release would hit the
  // same wall.
  const inFlight = or(
    eq(grabs.status, 'sent'),
    and(eq(grabs.status, 'failed'), inArray(grabs.reason, [...LOCAL_FAILURE_REASONS])),
  );

  return {
    async insert(row, episodeIds) {
      return db.transaction(async (tx) => {
        const [created] = await tx.insert(grabs).values(row).returning();
        if (!created) {
          throw new Error('Grab insert returned no row');
        }
        if (episodeIds.length > 0) {
          // The metadata refresh can purge an episode while its release is
          // being sent (#359); linking it would fail the foreign key and
          // roll the grab back. The lock keeps the rest from being purged
          // before this commits, in the id order the purge locks them in.
          const existing = await tx
            .select({ id: schema.tvEpisodes.id })
            .from(schema.tvEpisodes)
            .where(inArray(schema.tvEpisodes.id, episodeIds))
            .orderBy(asc(schema.tvEpisodes.id))
            .for('key share');
          if (existing.length > 0) {
            await tx
              .insert(grabEpisodes)
              .values(existing.map(({ id }) => ({ grabId: created.id, episodeId: id })));
          }
        }
        return created;
      });
    },

    async listBySeries(seriesId, limit) {
      return db
        .select({
          grab: grabs,
          clientName: schema.downloadClients.name,
        })
        .from(grabs)
        .innerJoin(schema.downloadClients, eq(grabs.clientId, schema.downloadClients.id))
        .where(eq(grabs.seriesId, seriesId))
        .orderBy(desc(grabs.createdAt))
        .limit(limit)
        .then((rows) =>
          rows.map(({ grab, clientName }) => ({ ...grab, clientName })),
        );
    },

    async findByTorrent(clientId, torrentId) {
      // The latest grab wins: a re-grab of the same torrent carries the
      // freshest root-folder override (if any).
      const [row] = await db
        .select()
        .from(grabs)
        .where(and(eq(grabs.clientId, clientId), eq(grabs.torrentId, torrentId)))
        .orderBy(desc(grabs.createdAt))
        .limit(1);
      return row ?? null;
    },

    async findAlbumScope(albumId) {
      // The grab row carries only the album id (#161); the attribution
      // authority is the tracked artist + album names (#280), read through
      // the join. A deleted album yields no row — the sweep falls back to
      // folder attribution.
      const [row] = await db
        .select({
          artist: schema.musicArtists.name,
          album: schema.musicAlbums.title,
          albumYear: schema.musicAlbums.year,
        })
        .from(schema.musicAlbums)
        .innerJoin(schema.musicArtists, eq(schema.musicAlbums.artistId, schema.musicArtists.id))
        .where(eq(schema.musicAlbums.id, albumId))
        .limit(1);
      return row ?? null;
    },

    async findBookScope(bookId) {
      const [row] = await db
        .select({
          author: schema.bookAuthors.name,
          title: schema.bookBooks.title,
          bookYear: schema.bookBooks.year,
        })
        .from(schema.bookBooks)
        .innerJoin(schema.bookAuthors, eq(schema.bookBooks.authorId, schema.bookAuthors.id))
        .where(eq(schema.bookBooks.id, bookId))
        .limit(1);
      return row ?? null;
    },

    async stampStatusByTorrent(clientId, torrentId, status, reason) {
      const updated = await db
        .update(grabs)
        .set({ status, reason, importedAt: status === 'imported' ? new Date() : null })
        .where(
          and(
            eq(grabs.clientId, clientId),
            eq(grabs.torrentId, torrentId),
            ne(grabs.status, 'imported'),
          ),
        )
        .returning({ id: grabs.id });
      return updated.length;
    },

    async setTorrentId(id, torrentId) {
      await db
        .update(grabs)
        .set({ torrentId })
        .where(and(eq(grabs.id, id), eq(grabs.status, 'sent')));
    },

    async listSent(clientId) {
      return db
        .select({
          id: grabs.id,
          title: grabs.title,
          torrentId: grabs.torrentId,
          createdAt: grabs.createdAt,
        })
        .from(grabs)
        .where(and(eq(grabs.clientId, clientId), eq(grabs.status, 'sent')));
    },

    async expireSentGrabs(ids, reason) {
      if (ids.length === 0) {
        return 0;
      }
      const updated = await db
        .update(grabs)
        .set({ status: 'failed', reason })
        .where(and(inArray(grabs.id, ids), eq(grabs.status, 'sent')))
        .returning({ id: grabs.id });
      return updated.length;
    },

    async grabsWithFiledItem(ids) {
      if (ids.length === 0) {
        return new Set();
      }
      const { movies, tvEpisodes: episodes, musicAlbums, musicTracks, bookEditions } = schema;
      const albumTracks = db
        .select({ id: musicTracks.id })
        .from(musicTracks)
        .where(eq(musicTracks.albumId, grabs.albumId));
      const rows = await db
        .select({ id: grabs.id })
        .from(grabs)
        .where(
          and(
            inArray(grabs.id, ids),
            or(
              exists(
                db
                  .select({ id: movies.id })
                  .from(movies)
                  .where(
                    and(
                      eq(movies.id, grabs.movieId),
                      or(isNotNull(movies.filePath), isNotNull(movies.mediaItemId)),
                    ),
                  ),
              ),
              // No scoped episode still lacks its file — or none is scoped.
              and(
                eq(grabs.moduleId, 'tv'),
                notExists(
                  db
                    .select({ id: grabEpisodes.id })
                    .from(grabEpisodes)
                    .innerJoin(episodes, eq(grabEpisodes.episodeId, episodes.id))
                    .where(
                      and(
                        eq(grabEpisodes.grabId, grabs.id),
                        isNull(episodes.filePath),
                        isNull(episodes.mediaItemId),
                      ),
                    ),
                ),
              ),
              exists(
                db
                  .select({ id: musicAlbums.id })
                  .from(musicAlbums)
                  .where(
                    and(eq(musicAlbums.id, grabs.albumId), isNotNull(musicAlbums.mediaItemId)),
                  ),
              ),
              and(
                exists(albumTracks),
                notExists(
                  db
                    .select({ id: musicTracks.id })
                    .from(musicTracks)
                    .where(
                      and(eq(musicTracks.albumId, grabs.albumId), isNull(musicTracks.filePath)),
                    ),
                ),
              ),
              exists(
                db
                  .select({ id: bookEditions.id })
                  .from(bookEditions)
                  .where(
                    and(
                      eq(bookEditions.bookId, grabs.bookId),
                      or(isNotNull(bookEditions.filePath), isNotNull(bookEditions.mediaItemId)),
                    ),
                  ),
              ),
            ),
          ),
        );
      return new Set(rows.map((row) => row.id));
    },

    async grabsByGuids(moduleId, guids) {
      const result = new Map<string, GrabVerdict>();
      if (guids.length === 0) {
        return result;
      }
      const rows = await db
        .select({
          guid: grabs.guid,
          status: grabs.status,
          reason: grabs.reason,
          createdAt: grabs.createdAt,
        })
        .from(grabs)
        .where(and(eq(grabs.moduleId, moduleId), inArray(grabs.guid, guids)));
      for (const row of rows) {
        if (row.guid === null) {
          continue;
        }
        // A guid can carry several grabs over time (retries); the newest
        // verdict is the one that matters.
        const existing = result.get(row.guid);
        if (existing === undefined || row.createdAt > existing.createdAt) {
          result.set(row.guid, {
            status: row.status,
            reason: row.reason,
            createdAt: row.createdAt,
          });
        }
      }
      return result;
    },

    async inFlightEpisodeIds() {
      const rows = await db
        .select({ episodeId: grabEpisodes.episodeId })
        .from(grabEpisodes)
        .innerJoin(grabs, eq(grabEpisodes.grabId, grabs.id))
        .where(inFlight);
      return new Set(rows.map((row) => row.episodeId));
    },

    async listByMovie(movieId, limit) {
      return db
        .select({
          grab: grabs,
          clientName: schema.downloadClients.name,
        })
        .from(grabs)
        .innerJoin(schema.downloadClients, eq(grabs.clientId, schema.downloadClients.id))
        .where(eq(grabs.movieId, movieId))
        .orderBy(desc(grabs.createdAt))
        .limit(limit)
        .then((rows) =>
          rows.map(({ grab, clientName }) => ({ ...grab, clientName })),
        );
    },

    async inFlightMovieIds() {
      // The movie scope lives on the grab row itself (#145) — no mapping
      // table; the isNull filter keeps the set typed (a movie grab always
      // carries its scope).
      const rows = await db
        .select({ movieId: grabs.movieId })
        .from(grabs)
        .where(and(inFlight, isNotNull(grabs.movieId)));
      return new Set(
        rows
          .map((row) => row.movieId)
          .filter((movieId): movieId is string => movieId !== null),
      );
    },

    async listByAlbum(albumId, limit) {
      return db
        .select({
          grab: grabs,
          clientName: schema.downloadClients.name,
        })
        .from(grabs)
        .innerJoin(schema.downloadClients, eq(grabs.clientId, schema.downloadClients.id))
        .where(eq(grabs.albumId, albumId))
        .orderBy(desc(grabs.createdAt))
        .limit(limit)
        .then((rows) =>
          rows.map(({ grab, clientName }) => ({ ...grab, clientName })),
        );
    },

    async inFlightAlbumIds() {
      // The music scope lives on the grab row itself (#161) — no mapping
      // table; the isNotNull filter keeps the set typed (a music grab
      // always carries its scope).
      const rows = await db
        .select({ albumId: grabs.albumId })
        .from(grabs)
        .where(and(inFlight, isNotNull(grabs.albumId)));
      return new Set(
        rows
          .map((row) => row.albumId)
          .filter((albumId): albumId is string => albumId !== null),
      );
    },

    async listByBook(bookId, limit) {
      return db
        .select({
          grab: grabs,
          clientName: schema.downloadClients.name,
        })
        .from(grabs)
        .innerJoin(schema.downloadClients, eq(grabs.clientId, schema.downloadClients.id))
        .where(eq(grabs.bookId, bookId))
        .orderBy(desc(grabs.createdAt))
        .limit(limit)
        .then((rows) =>
          rows.map(({ grab, clientName }) => ({ ...grab, clientName })),
        );
    },

    async inFlightBookIds() {
      // The book scope lives on the grab row itself (#176) — no mapping
      // table; the isNotNull filter keeps the set typed (a book grab
      // always carries its scope).
      const rows = await db
        .select({ bookId: grabs.bookId })
        .from(grabs)
        .where(and(inFlight, isNotNull(grabs.bookId)));
      return new Set(
        rows
          .map((row) => row.bookId)
          .filter((bookId): bookId is string => bookId !== null),
      );
    },

    // The #294 shields: items whose import landed recently, read exactly
    // like the in-flight sets — only the status and the window differ.
    async recentlyImportedEpisodeIds(since) {
      const rows = await db
        .select({ episodeId: grabEpisodes.episodeId })
        .from(grabEpisodes)
        .innerJoin(grabs, eq(grabEpisodes.grabId, grabs.id))
        .where(and(eq(grabs.status, 'imported'), gte(grabs.importedAt, since)));
      return new Set(rows.map((row) => row.episodeId));
    },

    async recentlyImportedMovieIds(since) {
      const rows = await db
        .select({ movieId: grabs.movieId })
        .from(grabs)
        .where(
          and(eq(grabs.status, 'imported'), gte(grabs.importedAt, since), isNotNull(grabs.movieId)),
        );
      return new Set(
        rows
          .map((row) => row.movieId)
          .filter((movieId): movieId is string => movieId !== null),
      );
    },

    async recentlyImportedAlbumIds(since) {
      const rows = await db
        .select({ albumId: grabs.albumId })
        .from(grabs)
        .where(
          and(eq(grabs.status, 'imported'), gte(grabs.importedAt, since), isNotNull(grabs.albumId)),
        );
      return new Set(
        rows
          .map((row) => row.albumId)
          .filter((albumId): albumId is string => albumId !== null),
      );
    },

    async recentlyImportedBookIds(since) {
      const rows = await db
        .select({ bookId: grabs.bookId })
        .from(grabs)
        .where(
          and(eq(grabs.status, 'imported'), gte(grabs.importedAt, since), isNotNull(grabs.bookId)),
        );
      return new Set(
        rows
          .map((row) => row.bookId)
          .filter((bookId): bookId is string => bookId !== null),
      );
    },
  };
}