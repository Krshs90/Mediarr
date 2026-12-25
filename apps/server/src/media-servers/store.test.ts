import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createMediaServerStore } from './store.js';

/**
 * The query sequence the #277 prune path must follow (same contract as the
 * library store — see libraries/store.test.ts): the server's item ids are
 * captured BEFORE the cascading delete, then the file-state clears, then
 * the delete itself.
 */
function seededDb(selectRows: Record<string, Array<{ id: string }>>) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      for (const [table, rows] of Object.entries(selectRows)) {
        if (sql.startsWith('select') && sql.includes(`"${table}"`)) {
          // pg-proxy maps rows positionally (mapResultRow reads
          // row[columnIndex]), so seeded rows must be value arrays in the
          // selected column's order.
          return { rows: rows.map((row) => [row.id]) };
        }
      }
      return { rows: [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

const CLEAR_TABLES = ['movies', 'tv_episodes', 'music_tracks', 'book_editions', 'music_albums'];

function updatedTables(queries: Array<{ sql: string }>): Array<string | undefined> {
  return queries.map((query) => /update "([a-z_]+)"/.exec(query.sql)?.[1]);
}

describe('createMediaServerStore — #277 prune cleanup', () => {
  it("remove captures the server's items, clears file state, then deletes", async () => {
    const { db, queries } = seededDb({
      media_libraries: [{ id: 'lib-1' }],
      media_items: [{ id: 'item-1' }],
    });
    const removed = await createMediaServerStore(db).remove('srv-1');

    expect(queries).toHaveLength(8);
    expect(queries[0]?.sql).toContain('select');
    expect(queries[0]?.sql).toContain('"media_libraries"');
    expect(queries[0]?.params).toEqual(['srv-1']);
    expect(queries[1]?.sql).toContain('select');
    expect(queries[1]?.sql).toContain('"media_items"');
    expect(queries[1]?.params).toEqual(['lib-1']);
    const updates = queries.slice(2, 7);
    expect(updatedTables(updates)).toEqual(CLEAR_TABLES);
    expect(updates.slice(0, 4).map((query) => query.params)).toEqual(
      Array(4).fill([null, null, 'item-1']),
    );
    expect(updates[4]?.params).toEqual([null, 'item-1']);
    expect(queries[7]?.sql).toContain('delete from "media_servers"');
    expect(removed).toBe(false);
  });

  it('remove of a server without libraries skips the clears', async () => {
    const { db, queries } = seededDb({});
    const removed = await createMediaServerStore(db).remove('srv-1');

    expect(queries).toHaveLength(2); // the library select + the server delete
    expect(queries[0]?.sql).toContain('select');
    expect(queries[1]?.sql).toContain('delete from "media_servers"');
    expect(removed).toBe(false);
  });
});