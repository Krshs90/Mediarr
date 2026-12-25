import { type MediarrDb, schema } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createDownloadClientStore } from './store.js';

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

describe('download-client store — setHealth', () => {
  it('matches the probed configuration', async () => {
    const { db, queries } = recordingDb();
    await createDownloadClientStore(db).setHealth('c1', null, {
      type: 'transmission',
      url: 'http://host:9091',
      username: 'mediarr',
      password: 'ciphertext',
    });
    expect(queries[0]?.sql).toMatch(
      /where \(.*"id" = \$2 and .*"type" = \$3 and .*"url" = \$4 and .*"username" = \$5 and .*"password" = \$6\)$/,
    );
    expect(queries[0]?.params.slice(1)).toEqual([
      'c1',
      'transmission',
      'http://host:9091',
      'mediarr',
      'ciphertext',
    ]);
  });

  it('matches absent credentials with IS NULL', async () => {
    const { db, queries } = recordingDb();
    await createDownloadClientStore(db).setHealth('c1', null, {
      type: 'transmission',
      url: 'http://host:9091',
      username: null,
      password: null,
    });
    expect(queries[0]?.sql).toMatch(/"username" is null and .*"password" is null\)$/);
  });

  it('is unconditional without a probed configuration', async () => {
    const { db, queries } = recordingDb();
    await createDownloadClientStore(db).setHealth('c1', null);
    expect(queries[0]?.sql).toMatch(/where "download_clients"."id" = \$2$/);
  });
});
