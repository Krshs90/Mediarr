import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createTvRefreshStore } from './refresh-store.js';

/**
 * The refresh tests run against a fake store, so what the purge asks the
 * database is checked here with a driver that records each query and answers
 * with the next prepared result. The proxy driver has no transactions of its
 * own; the callback runs on the same recorder.
 */
function recordingDb(results: unknown[][][]) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: results[queries.length - 1] ?? [] };
    },
    { schema },
  );
  const withTransaction = Object.assign(db, {
    transaction: (run: (tx: unknown) => Promise<unknown>) => run(db),
  });
  return { db: withTransaction as unknown as MediarrDb, queries };
}

const KEEP = new Map([[1, new Set(['1'])]]);

describe('tv refresh store — purgeStaleProviderEpisodes', () => {
  it('stops when the series no longer carries the id the sweep fetched', async () => {
    const { db, queries } = recordingDb([[]]);
    const purged = await createTvRefreshStore(db).purgeStaleProviderEpisodes('series-1', 100, KEEP);

    expect(purged).toBe(0);
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('"tv_series"."tmdb_id" = ');
    expect(queries[0]?.sql).toContain('for no key update');
    expect(queries[0]?.params).toEqual(['series-1', 100]);
  });

  it('deletes only the rows the match omits, re-checking files and grabs', async () => {
    const { db, queries } = recordingDb([
      [['series-1']],
      [
        ['ep-kept', 1, '1'],
        ['ep-stale', 1, '9'],
        ['ep-old-season', 2, '1'],
      ],
      // The database refused one of the two: it has a file or a grab by now.
      [['ep-stale']],
    ]);
    const purged = await createTvRefreshStore(db).purgeStaleProviderEpisodes('series-1', 100, KEEP);

    expect(purged).toBe(1);
    expect(queries).toHaveLength(3);
    for (const query of queries.slice(1)) {
      expect(query.sql).toContain('"tv_episodes"."provider_created" = ');
      expect(query.sql).toContain('"tv_episodes"."media_item_id" is null');
      expect(query.sql).toContain('"tv_episodes"."file_path" is null');
    }
    expect(queries[1]?.sql).toContain('for update of "tv_episodes"');
    expect(queries[2]?.sql).toMatch(/^delete from "tv_episodes"/);
    expect(queries[2]?.sql).toContain('not exists (select "id" from "download_grab_episodes"');
    expect(queries[2]?.params).toEqual(['ep-stale', 'ep-old-season', true]);
  });

  it('skips the delete when the match still lists every row', async () => {
    const { db, queries } = recordingDb([[['series-1']], [['ep-kept', 1, '1']]]);
    expect(
      await createTvRefreshStore(db).purgeStaleProviderEpisodes('series-1', 100, KEEP),
    ).toBe(0);
    expect(queries).toHaveLength(2);
  });
});
