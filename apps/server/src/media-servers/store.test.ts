import { type MediarrDb, schema } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createMediaServerStore } from './store.js';

/**
 * The SQL behind the health write. The service tests run against fakes, so
 * the guard that keeps a stale probe off an edited row is checked here: a
 * driver that records each query and answers with no rows.
 */
function recordingDb() {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

describe('media-server store — setHealth', () => {
  it('matches the probed configuration', async () => {
    const { db, queries } = recordingDb();
    await createMediaServerStore(db).setHealth('s1', null, {
      type: 'plex',
      url: 'http://host:32400',
      credential: 'ciphertext',
    });
    expect(queries[0]?.sql).toMatch(
      /where \(.*"id" = \$2 and .*"type" = \$3 and .*"url" = \$4 and .*"credential" = \$5\)$/,
    );
    expect(queries[0]?.params.slice(1)).toEqual(['s1', 'plex', 'http://host:32400', 'ciphertext']);
  });

  it('is unconditional without a probed configuration', async () => {
    const { db, queries } = recordingDb();
    await createMediaServerStore(db).setHealth('s1', null);
    expect(queries[0]?.sql).toMatch(/where "media_servers"."id" = \$2$/);
  });
});
