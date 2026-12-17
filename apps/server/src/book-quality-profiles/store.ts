import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { BookQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the book quality-profile service (issue
 * #45) needs, so profile validation and author assignment can be tested
 * without a live Postgres — same pattern as MusicQualityProfileStore in
 * music-quality-profiles/store.ts (#41). `qualities` is raw jsonb — the
 * service validates the BOOK_QUALITY shape because @mediarr/db doesn't
 * depend on @mediarr/shared.
 */
export interface BookQualityProfileRow {
  id: string;
  name: string;
  isDefault: boolean;
  qualities: unknown;
  upgradeAllowed: boolean;
  createdAt: Date;
}

export interface BookQualityProfileStore {
  list(): Promise<BookQualityProfileRow[]>;
  getById(id: string): Promise<BookQualityProfileRow | null>;
  getByName(name: string): Promise<BookQualityProfileRow | null>;
  /** The seeded default profile ('Any'), or null when none is flagged. */
  getDefault(): Promise<BookQualityProfileRow | null>;
  insert(row: {
    name: string;
    qualities: BookQuality[];
    upgradeAllowed: boolean;
    isDefault?: boolean;
  }): Promise<BookQualityProfileRow>;
  update(
    id: string,
    patch: { name?: string; qualities?: BookQuality[]; upgradeAllowed?: boolean },
  ): Promise<BookQualityProfileRow | null>;
  remove(id: string): Promise<boolean>;
  authorExists(authorId: string): Promise<boolean>;
  /** The assigned profile id; null means the author falls back to the default. */
  getAuthorQualityProfileId(authorId: string): Promise<string | null>;
  setAuthorQualityProfileId(authorId: string, profileId: string | null): Promise<boolean>;
}

export function createBookQualityProfileStore(db: MediarrDb): BookQualityProfileStore {
  return {
    async list() {
      return db.select().from(schema.bookQualityProfiles);
    },
    async getById(id) {
      const [row] = await db
        .select()
        .from(schema.bookQualityProfiles)
        .where(eq(schema.bookQualityProfiles.id, id))
        .limit(1);
      return row ?? null;
    },
    async getByName(name) {
      const [row] = await db
        .select()
        .from(schema.bookQualityProfiles)
        .where(eq(schema.bookQualityProfiles.name, name))
        .limit(1);
      return row ?? null;
    },
    async getDefault() {
      const [row] = await db
        .select()
        .from(schema.bookQualityProfiles)
        .where(eq(schema.bookQualityProfiles.isDefault, true))
        .limit(1);
      return row ?? null;
    },
    async insert(row) {
      const [created] = await db.insert(schema.bookQualityProfiles).values(row).returning();
      if (!created) {
        throw new Error('Book quality profile insert returned no row');
      }
      return created;
    },
    async update(id, patch) {
      const [updated] = await db
        .update(schema.bookQualityProfiles)
        .set(patch)
        .where(eq(schema.bookQualityProfiles.id, id))
        .returning();
      return updated ?? null;
    },
    async remove(id) {
      const deleted = await db
        .delete(schema.bookQualityProfiles)
        .where(eq(schema.bookQualityProfiles.id, id))
        .returning();
      return deleted.length > 0;
    },
    async authorExists(authorId) {
      const [row] = await db
        .select({ id: schema.bookAuthors.id })
        .from(schema.bookAuthors)
        .where(eq(schema.bookAuthors.id, authorId))
        .limit(1);
      return row !== undefined;
    },
    async getAuthorQualityProfileId(authorId) {
      const [row] = await db
        .select({ qualityProfileId: schema.bookAuthors.qualityProfileId })
        .from(schema.bookAuthors)
        .where(eq(schema.bookAuthors.id, authorId))
        .limit(1);
      if (!row) return null;
      return row.qualityProfileId;
    },
    async setAuthorQualityProfileId(authorId, profileId) {
      const updated = await db
        .update(schema.bookAuthors)
        .set({ qualityProfileId: profileId })
        .where(eq(schema.bookAuthors.id, authorId))
        .returning();
      return updated.length > 0;
    },
  };
}
