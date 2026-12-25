import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createMediaServerStore } from './store.js';

/** A driver that records each query and answers with no rows. */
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

describe('createMediaServerStore — remove (#277)', () => {
  it('only deletes the server: linked module rows stay owned', async () => {
    const { db, queries } = recordingDb();
    const removed = await createMediaServerStore(db).remove('srv-1');

    // No file-state clear: disconnecting a server does not remove any file,
    // and clearing would make the wanted sweeps re-download owned media.
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('delete from "media_servers"');
    expect(queries[0]?.params).toEqual(['srv-1']);
    expect(removed).toBe(false); // the driver answered the delete with no rows
  });
});
