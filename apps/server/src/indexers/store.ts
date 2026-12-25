import { and, eq, isNull } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { IndexerHealth, IndexerProtocol } from '@mediarr/shared';

/**
 * Minimal persistence surface the indexer service (issue #76) needs, so
 * credential encryption and validation can be tested without a live Postgres
 * (same pattern as MediaServerStore in media-servers/store.ts).
 * `categories` is raw jsonb — @mediarr/db doesn't depend on @mediarr/shared,
 * so the service layer treats it as an opaque value and only the API
 * boundary validates the shape.
 */
export interface IndexerRow {
  id: string;
  name: string;
  protocol: IndexerProtocol;
  /** Built-in scraper definition id (#244); null for every other protocol. */
  definition: string | null;
  baseUrl: string;
  /** AES-256-GCM ciphertext (base64.iv.base64.tag.base64.data), never plaintext;
   * null for public indexers that authenticate nothing (#238). */
  apiKey: string | null;
  /** jsonb array of Torznab/Newznab category ids; written only from validated input. */
  categories: unknown;
  enabled: boolean;
  createdAt: Date;
  /** Last health-check outcome (INDEXER_HEALTH shape); null until first check. */
  health: unknown;
}

/** The configuration a health probe ran against. */
export type ProbedIndexerConfig = Pick<
  IndexerRow,
  'protocol' | 'definition' | 'baseUrl' | 'apiKey'
>;

export interface IndexerStore {
  list(): Promise<IndexerRow[]>;
  getById(id: string): Promise<IndexerRow | null>;
  getByName(name: string): Promise<IndexerRow | null>;
  insert(row: {
    name: string;
    protocol: IndexerProtocol;
    definition: string | null;
    baseUrl: string;
    apiKey: string | null;
    categories: number[];
    enabled: boolean;
  }): Promise<IndexerRow>;
  update(
    id: string,
    patch: {
      name?: string;
      protocol?: IndexerProtocol;
      definition?: string | null;
      baseUrl?: string;
      apiKey?: string | null;
      categories?: number[];
      enabled?: boolean;
    },
  ): Promise<IndexerRow | null>;
  remove(id: string): Promise<boolean>;
  /**
   * Persists (or clears, with null) the last health-check outcome (#79).
   * With `probed`, the write only lands while the row still carries that
   * configuration, so a slow probe never reports on an indexer that was
   * edited in the meantime.
   */
  setHealth(
    id: string,
    health: IndexerHealth | null,
    probed?: ProbedIndexerConfig,
  ): Promise<void>;
}

export function createIndexerStore(db: MediarrDb): IndexerStore {
  return {
    async list() {
      return db.select().from(schema.indexers);
    },
    async getById(id) {
      const [row] = await db
        .select()
        .from(schema.indexers)
        .where(eq(schema.indexers.id, id))
        .limit(1);
      return row ?? null;
    },
    async getByName(name) {
      const [row] = await db
        .select()
        .from(schema.indexers)
        .where(eq(schema.indexers.name, name))
        .limit(1);
      return row ?? null;
    },
    async insert(row) {
      const [created] = await db.insert(schema.indexers).values(row).returning();
      if (!created) {
        throw new Error('Indexer insert returned no row');
      }
      return created;
    },
    async update(id, patch) {
      const [updated] = await db
        .update(schema.indexers)
        .set(patch)
        .where(eq(schema.indexers.id, id))
        .returning();
      return updated ?? null;
    },
    async remove(id) {
      const deleted = await db
        .delete(schema.indexers)
        .where(eq(schema.indexers.id, id))
        .returning();
      return deleted.length > 0;
    },
    async setHealth(id, health, probed) {
      const { indexers } = schema;
      const unchanged = probed && [
        eq(indexers.protocol, probed.protocol),
        eq(indexers.baseUrl, probed.baseUrl),
        probed.definition === null
          ? isNull(indexers.definition)
          : eq(indexers.definition, probed.definition),
        probed.apiKey === null ? isNull(indexers.apiKey) : eq(indexers.apiKey, probed.apiKey),
      ];
      await db
        .update(indexers)
        .set({ health })
        .where(and(eq(indexers.id, id), ...(unchanged ?? [])));
    },
  };
}