import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createTvWantedStore } from './store.js';

/**
 * The sweep tests run against a fake store, so what missingEpisodeIds asks
 * the database is checked here with a driver that records each query.
 */
function recordingDb(rows: unknown[][] = []) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

describe('tv wanted store — missingEpisodeIds', () => {
  it('asks for the file-less episodes of one season', async () => {
    const { db, queries } = recordingDb([['ep-1'], ['ep-2']]);
    const ids = await createTvWantedStore(db).missingEpisodeIds('series-1', 3, [1, 2]);
    expect(ids).toEqual(['ep-1', 'ep-2']);
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('"tv_episodes"."file_path" is null');
    expect(queries[0]?.sql).toContain('"tv_episodes"."media_item_id" is null');
    // Episode numbers are stored as text.
    expect(queries[0]?.params).toEqual(['series-1', 3, '1', '2']);
  });

  it('skips the query when no episode is asked for', async () => {
    const { db, queries } = recordingDb();
    expect(await createTvWantedStore(db).missingEpisodeIds('series-1', 3, [])).toEqual([]);
    expect(queries).toHaveLength(0);
  });
});
