import { desc, eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Minimal persistence surface the API token service (issue #215) needs, so
 * hashing, ownership guards and session resolution can be tested without a
 * live Postgres (same pattern as UserStore).
 */
export interface ApiTokenRow {
  id: string;
  userId: string;
  name: string;
  /** SHA-256 hex digest of the plaintext token — never the token itself. */
  tokenHash: string;
  /** First 8 characters of the plaintext, for display only. */
  tokenPrefix: string;
  lastUsedAt: Date | null;
  createdAt: Date;
}

export interface ApiTokenStore {
  insert(row: {
    userId: string;
    name: string;
    tokenHash: string;
    tokenPrefix: string;
  }): Promise<ApiTokenRow>;
  /** Newest first — the listings and the UI show creation order reversed. */
  listByUser(userId: string): Promise<ApiTokenRow[]>;
  listAll(): Promise<ApiTokenRow[]>;
  countByUser(userId: string): Promise<number>;
  getById(id: string): Promise<ApiTokenRow | null>;
  getByHash(tokenHash: string): Promise<ApiTokenRow | null>;
  setLastUsedAt(id: string, at: Date): Promise<void>;
  remove(id: string): Promise<boolean>;
}

export function createApiTokenStore(db: MediarrDb): ApiTokenStore {
  return {
    async insert(row) {
      const [created] = await db.insert(schema.apiTokens).values(row).returning();
      if (!created) {
        throw new Error('API token insert returned no row');
      }
      return created;
    },
    async listByUser(userId) {
      return db
        .select()
        .from(schema.apiTokens)
        .where(eq(schema.apiTokens.userId, userId))
        .orderBy(desc(schema.apiTokens.createdAt));
    },
    async listAll() {
      return db.select().from(schema.apiTokens).orderBy(desc(schema.apiTokens.createdAt));
    },
    async countByUser(userId) {
      // The per-user cap is small (API_TOKEN_LIMIT_PER_USER), so counting
      // rows beats maintaining a counter or a SQL COUNT round-trip shape.
      const rows = await db
        .select({ id: schema.apiTokens.id })
        .from(schema.apiTokens)
        .where(eq(schema.apiTokens.userId, userId));
      return rows.length;
    },
    async getById(id) {
      const [row] = await db
        .select()
        .from(schema.apiTokens)
        .where(eq(schema.apiTokens.id, id))
        .limit(1);
      return row ?? null;
    },
    async getByHash(tokenHash) {
      const [row] = await db
        .select()
        .from(schema.apiTokens)
        .where(eq(schema.apiTokens.tokenHash, tokenHash))
        .limit(1);
      return row ?? null;
    },
    async setLastUsedAt(id, at) {
      await db
        .update(schema.apiTokens)
        .set({ lastUsedAt: at })
        .where(eq(schema.apiTokens.id, id));
    },
    async remove(id) {
      const deleted = await db
        .delete(schema.apiTokens)
        .where(eq(schema.apiTokens.id, id))
        .returning();
      return deleted.length > 0;
    },
  };
}