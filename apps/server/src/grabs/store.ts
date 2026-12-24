import { and, desc, eq, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { GrabStatus, RootFolderModule } from '@mediarr/shared';
import { LOCAL_FAILURE_REASONS } from '../download-import/failures.js';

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

export interface DownloadGrabStore {
  /**
   * Records a grab and its episode scope (the wanted sweep's in-flight
   * markers) atomically — a grab without its scope would be re-searched.
   */
  insert(row: DownloadGrabNewRow, episodeIds: string[]): Promise<DownloadGrabRow>;
  /** Newest first — the per-series history surface. */
  listBySeries(seriesId: string, limit: number): Promise<DownloadGrabRowWithClient[]>;
  /** The latest grab for a client+torrent — the import sweep's attribution and root-folder override lookup. */
  findByTorrent(clientId: string, torrentId: string): Promise<DownloadGrabRow | null>;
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
  /**
   * Backfills the torrent id onto `sent` grabs whose id is unknown (a
   * qBittorrent .torrent add returns none), matching the release title
   * against the torrent name. Returns how many rows changed.
   */
  stampTorrentIdByName(clientId: string, title: string, torrentId: string): Promise<number>;
  /** `sent` grabs with an unknown torrent id — the sweep's name-match candidates. */
  listSentUnattributed(clientId: string): Promise<Array<{ id: string; title: string }>>;
  /** `sent` grabs of a client — the stale-grab expiry's input (#281). */
  listSent(
    clientId: string,
  ): Promise<Array<{ id: string; torrentId: string | null; createdAt: Date }>>;
  /**
   * Fails the given `sent` grabs with a static expiry reason (#281) —
   * their torrent left the client or never completed. Returns how many
   * rows changed; a grab a racing sweep already stamped is left alone.
   */
  expireSentGrabs(ids: string[], reason: string): Promise<number>;
  /**
   * Existing grabs by guid (the wanted sweep's dedupe): maps each guid to
   * its latest grab's status and creation time. Guids with no grab are
   * absent from the map.
   */
  grabsByGuids(
    moduleId: RootFolderModule,
    guids: string[],
  ): Promise<Map<string, { status: GrabStatus; createdAt: Date }>>;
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
          await tx.insert(grabEpisodes).values(
            episodeIds.map((episodeId) => ({ grabId: created.id, episodeId })),
          );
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

    async stampStatusByTorrent(clientId, torrentId, status, reason) {
      const updated = await db
        .update(grabs)
        .set({ status, reason })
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

    async stampTorrentIdByName(clientId, title, torrentId) {
      const updated = await db
        .update(grabs)
        .set({ torrentId })
        .where(
          and(
            eq(grabs.clientId, clientId),
            eq(grabs.title, title),
            eq(grabs.status, 'sent'),
            isNull(grabs.torrentId),
          ),
        )
        .returning({ id: grabs.id });
      return updated.length;
    },

    async listSentUnattributed(clientId) {
      return db
        .select({ id: grabs.id, title: grabs.title })
        .from(grabs)
        .where(
          and(
            eq(grabs.clientId, clientId),
            eq(grabs.status, 'sent'),
            isNull(grabs.torrentId),
          ),
        );
    },

    async listSent(clientId) {
      return db
        .select({ id: grabs.id, torrentId: grabs.torrentId, createdAt: grabs.createdAt })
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

    async grabsByGuids(moduleId, guids) {
      const result = new Map<string, { status: GrabStatus; createdAt: Date }>();
      if (guids.length === 0) {
        return result;
      }
      const rows = await db
        .select({ guid: grabs.guid, status: grabs.status, createdAt: grabs.createdAt })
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
          result.set(row.guid, { status: row.status, createdAt: row.createdAt });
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
  };
}