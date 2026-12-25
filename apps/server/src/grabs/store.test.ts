import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createBookWantedStore } from '../book-wanted/store.js';
import { createMovieWantedStore } from '../movie-wanted/store.js';
import { createMusicWantedStore } from '../music-wanted/store.js';
import { createTvWantedStore } from '../tv-wanted/store.js';
import { createDownloadGrabStore, type DownloadGrabNewRow } from './store.js';

/**
 * The SQL behind the wanted sweeps' re-grab shield (#294). The sweep tests
 * run against fakes, so what the stores really ask the database is checked
 * here: a driver that records each query and answers with no rows.
 */
function recordingDb(answer: (sql: string) => unknown[][] = () => []) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: answer(sql) };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

const SINCE = new Date('2026-12-23T12:00:00.000Z');

describe('download grab store — the #294 shield', () => {
  it.each([
    'recentlyImportedEpisodeIds',
    'recentlyImportedMovieIds',
    'recentlyImportedAlbumIds',
    'recentlyImportedBookIds',
  ] as const)('%s counts from the import, not from the grab', async (method) => {
    const { db, queries } = recordingDb();
    // eslint-disable-next-line security/detect-object-injection -- fixed method names from the table above
    await createDownloadGrabStore(db)[method](SINCE);
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('"download_grabs"."imported_at" >= ');
    expect(queries[0]?.sql).not.toContain('created_at');
    expect(queries[0]?.params).toEqual(['imported', SINCE.toISOString()]);
  });

  it('stamps the import time with an imported verdict only', async () => {
    const { db, queries } = recordingDb();
    const store = createDownloadGrabStore(db);
    const before = Date.now();
    await store.stampStatusByTorrent('c1', 't1', 'imported', null);
    await store.stampStatusByTorrent('c1', 't2', 'failed', 'io_error');

    expect(queries[0]?.sql).toContain('"imported_at" = $');
    const [status, , importedAt] = queries[0]?.params ?? [];
    expect(status).toBe('imported');
    expect(Date.parse(String(importedAt))).toBeGreaterThanOrEqual(before);
    expect(queries[1]?.params.slice(0, 3)).toEqual(['failed', 'io_error', null]);
  });
});

describe('TV wanted store — multi-episode rows (#389)', () => {
  it('leaves them out before the limit applies (#389)', async () => {
    const { db, queries } = recordingDb();
    await createTvWantedStore(db).listWanted(SINCE, SINCE, 10, new Set());
    const sql = queries[0]?.sql ?? '';
    expect(sql).toContain(`"tv_episodes"."episode_number" ~ '^[0-9]+$'`);
    expect(sql.indexOf('~')).toBeLessThan(sql.lastIndexOf(' limit '));
  });
});

describe('wanted stores — excluded ids (#294)', () => {
  const NONE = new Set<string>();
  const IDS = new Set(['id-1', 'id-2']);
  const cases = [
    {
      name: 'episodes',
      column: '"tv_episodes"."id"',
      list: (db: MediarrDb, ids: Set<string>) =>
        createTvWantedStore(db).listWanted(SINCE, SINCE, 40, ids),
    },
    {
      name: 'movies',
      column: '"movies"."id"',
      list: (db: MediarrDb, ids: Set<string>) =>
        createMovieWantedStore(db).listWanted(SINCE, 40, ids),
    },
    {
      name: 'albums',
      column: '"music_albums"."id"',
      list: (db: MediarrDb, ids: Set<string>) =>
        createMusicWantedStore(db).listWanted(SINCE, 40, ids),
    },
    {
      name: 'books',
      column: '"book_books"."id"',
      list: (db: MediarrDb, ids: Set<string>) =>
        createBookWantedStore(db).listWanted(SINCE, 40, ids),
    },
  ];

  it.each(cases)('leaves excluded $name out before the limit applies', async ({ column, list }) => {
    const { db, queries } = recordingDb();
    await list(db, IDS);
    await list(db, NONE);
    const [excluding, plain] = queries;
    expect(excluding?.sql).toContain(`${column} not in (`);
    expect(excluding?.sql.indexOf('not in (')).toBeLessThan(
      excluding?.sql.lastIndexOf(' limit ') ?? -1,
    );
    expect(excluding?.params).toEqual(expect.arrayContaining([...IDS]));
    expect(plain?.sql).not.toContain('not in (');
  });

  it('checks parent monitoring and excludes season 0 specials (#297)', async () => {
    const { db, queries } = recordingDb();
    await createTvWantedStore(db).listWanted(SINCE, SINCE, 40, NONE);
    await createMusicWantedStore(db).listWanted(SINCE, 40, NONE);
    await createBookWantedStore(db).listWanted(SINCE, 40, NONE);

    const [tvQuery, musicQuery, bookQuery] = queries;
    expect(tvQuery?.sql).toContain('"tv_seasons"."season_number" <>');
    expect(tvQuery?.params).toContain(0);
    expect(musicQuery?.sql).toContain('"music_artists"."monitored" =');
    expect(bookQuery?.sql).toContain('"book_authors"."monitored" =');
  });
});

describe('download grab store — scope attribution (#280)', () => {
  it('findAlbumScope reads the album through its artist', async () => {
    const { db, queries } = recordingDb();
    const scope = await createDownloadGrabStore(db).findAlbumScope('album-1');
    expect(scope).toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('inner join "music_artists"');
    // The limit is a bound parameter too.
    expect(queries[0]?.params).toEqual(['album-1', 1]);
  });

  it('findBookScope reads the book through its author', async () => {
    const { db, queries } = recordingDb();
    const scope = await createDownloadGrabStore(db).findBookScope('book-1');
    expect(scope).toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('inner join "book_authors"');
    expect(queries[0]?.params).toEqual(['book-1', 1]);
  });
});

describe('download grab store — insert', () => {
  const ROW: DownloadGrabNewRow = {
    moduleId: 'tv',
    seriesId: 'series-1',
    movieId: null,
    albumId: null,
    bookId: null,
    title: 'Show.S01E05E06.1080p',
    downloadUrl: 'magnet:?xt=urn:btih:abc',
    guid: 'guid-1',
    size: null,
    seeders: null,
    category: null,
    clientId: 'client-1',
    torrentId: 'torrent-1',
    status: 'sent',
    reason: null,
    rootFolderId: null,
  };

  /** The proxy driver has no transactions; the callback runs on the recorder. */
  function insertDb(existing: string[]) {
    const { db, queries } = recordingDb((sql) => {
      if (sql.startsWith('insert into "download_grabs"')) return [['grab-1']];
      if (sql.startsWith('select')) return existing.map((id) => [id]);
      return [];
    });
    const withTransaction = Object.assign(db, {
      transaction: (run: (tx: unknown) => Promise<unknown>) => run(db),
    });
    return { db: withTransaction as unknown as MediarrDb, queries };
  }

  it('records the grab without the episodes that were purged meanwhile', async () => {
    const { db, queries } = insertDb(['ep-5']);
    const created = await createDownloadGrabStore(db).insert(ROW, ['ep-5', 'ep-6']);

    expect(created.id).toBe('grab-1');
    expect(queries).toHaveLength(3);
    expect(queries[1]?.sql).toContain('for key share');
    expect(queries[2]?.sql).toMatch(/^insert into "download_grab_episodes"/);
    expect(queries[2]?.params).toEqual(['grab-1', 'ep-5']);
  });

  it('still records the grab when every episode is gone', async () => {
    const { db, queries } = insertDb([]);
    const created = await createDownloadGrabStore(db).insert(ROW, ['ep-5']);

    expect(created.id).toBe('grab-1');
    expect(queries.some(({ sql }) => sql.includes('into "download_grab_episodes"'))).toBe(false);
  });
});
