import { and, eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { QualityProfileModuleId } from './modules.js';

/**
 * Minimal persistence surface the quality-profile service (issue #205,
 * consolidating #109/#37/#41/#45) needs, so profile validation and entity
 * assignment can be tested without a live Postgres (same pattern as
 * RootFolderStore in root-folders/store.ts).
 *
 * The shared `quality_profiles` table carries a `module` discriminator:
 * every profile query is scoped to the store's module, so one module can
 * never read or mutate another module's rows even by id. `qualities` is
 * raw jsonb — the service validates the module's criteria schema because
 * @mediarr/db doesn't depend on @mediarr/shared.
 */
export interface QualityProfileRow {
  id: string;
  module: string;
  name: string;
  isDefault: boolean;
  qualities: unknown;
  upgradeAllowed: boolean;
  createdAt: Date;
}

export interface QualityProfileStore {
  list(): Promise<QualityProfileRow[]>;
  getById(id: string): Promise<QualityProfileRow | null>;
  getByName(name: string): Promise<QualityProfileRow | null>;
  /** The module's seeded default profile ('Any'), or null when none is flagged. */
  getDefault(): Promise<QualityProfileRow | null>;
  insert(row: {
    name: string;
    qualities: unknown[];
    upgradeAllowed: boolean;
    isDefault?: boolean;
  }): Promise<QualityProfileRow>;
  update(
    id: string,
    patch: { name?: string; qualities?: unknown[]; upgradeAllowed?: boolean },
  ): Promise<QualityProfileRow | null>;
  remove(id: string): Promise<boolean>;
  entityExists(entityId: string): Promise<boolean>;
  /** The assigned profile id; null means the entity falls back to the default. */
  getEntityQualityProfileId(entityId: string): Promise<string | null>;
  setEntityQualityProfileId(entityId: string, profileId: string | null): Promise<boolean>;
}

export function createQualityProfileStore(
  db: MediarrDb,
  moduleId: QualityProfileModuleId,
): QualityProfileStore {
  const profiles = schema.qualityProfiles;

  return {
    async list() {
      return db.select().from(profiles).where(eq(profiles.module, moduleId));
    },
    async getById(id) {
      const [row] = await db
        .select()
        .from(profiles)
        .where(and(eq(profiles.id, id), eq(profiles.module, moduleId)))
        .limit(1);
      return row ?? null;
    },
    async getByName(name) {
      const [row] = await db
        .select()
        .from(profiles)
        .where(and(eq(profiles.name, name), eq(profiles.module, moduleId)))
        .limit(1);
      return row ?? null;
    },
    async getDefault() {
      const [row] = await db
        .select()
        .from(profiles)
        .where(and(eq(profiles.isDefault, true), eq(profiles.module, moduleId)))
        .limit(1);
      return row ?? null;
    },
    async insert(row) {
      const [created] = await db
        .insert(profiles)
        .values({ ...row, module: moduleId })
        .returning();
      if (!created) {
        throw new Error('Quality profile insert returned no row');
      }
      return created;
    },
    async update(id, patch) {
      const [updated] = await db
        .update(profiles)
        .set(patch)
        .where(and(eq(profiles.id, id), eq(profiles.module, moduleId)))
        .returning();
      return updated ?? null;
    },
    async remove(id) {
      const deleted = await db
        .delete(profiles)
        .where(and(eq(profiles.id, id), eq(profiles.module, moduleId)))
        .returning();
      return deleted.length > 0;
    },
    // The assignment tables are per-module by design (tv_series, movies,
    // music_artists, book_authors), so the three entity methods switch on
    // the store's module — explicit per table keeps every query typed.
    async entityExists(entityId) {
      switch (moduleId) {
        case 'tv': {
          const [row] = await db
            .select({ id: schema.tvSeries.id })
            .from(schema.tvSeries)
            .where(eq(schema.tvSeries.id, entityId))
            .limit(1);
          return row !== undefined;
        }
        case 'movies': {
          const [row] = await db
            .select({ id: schema.movies.id })
            .from(schema.movies)
            .where(eq(schema.movies.id, entityId))
            .limit(1);
          return row !== undefined;
        }
        case 'music': {
          const [row] = await db
            .select({ id: schema.musicArtists.id })
            .from(schema.musicArtists)
            .where(eq(schema.musicArtists.id, entityId))
            .limit(1);
          return row !== undefined;
        }
        case 'books': {
          const [row] = await db
            .select({ id: schema.bookAuthors.id })
            .from(schema.bookAuthors)
            .where(eq(schema.bookAuthors.id, entityId))
            .limit(1);
          return row !== undefined;
        }
      }
    },
    async getEntityQualityProfileId(entityId) {
      switch (moduleId) {
        case 'tv': {
          const [row] = await db
            .select({ qualityProfileId: schema.tvSeries.qualityProfileId })
            .from(schema.tvSeries)
            .where(eq(schema.tvSeries.id, entityId))
            .limit(1);
          if (!row) return null;
          return row.qualityProfileId;
        }
        case 'movies': {
          const [row] = await db
            .select({ qualityProfileId: schema.movies.qualityProfileId })
            .from(schema.movies)
            .where(eq(schema.movies.id, entityId))
            .limit(1);
          if (!row) return null;
          return row.qualityProfileId;
        }
        case 'music': {
          const [row] = await db
            .select({ qualityProfileId: schema.musicArtists.qualityProfileId })
            .from(schema.musicArtists)
            .where(eq(schema.musicArtists.id, entityId))
            .limit(1);
          if (!row) return null;
          return row.qualityProfileId;
        }
        case 'books': {
          const [row] = await db
            .select({ qualityProfileId: schema.bookAuthors.qualityProfileId })
            .from(schema.bookAuthors)
            .where(eq(schema.bookAuthors.id, entityId))
            .limit(1);
          if (!row) return null;
          return row.qualityProfileId;
        }
      }
    },
    async setEntityQualityProfileId(entityId, profileId) {
      switch (moduleId) {
        case 'tv': {
          const updated = await db
            .update(schema.tvSeries)
            .set({ qualityProfileId: profileId })
            .where(eq(schema.tvSeries.id, entityId))
            .returning();
          return updated.length > 0;
        }
        case 'movies': {
          const updated = await db
            .update(schema.movies)
            .set({ qualityProfileId: profileId })
            .where(eq(schema.movies.id, entityId))
            .returning();
          return updated.length > 0;
        }
        case 'music': {
          const updated = await db
            .update(schema.musicArtists)
            .set({ qualityProfileId: profileId })
            .where(eq(schema.musicArtists.id, entityId))
            .returning();
          return updated.length > 0;
        }
        case 'books': {
          const updated = await db
            .update(schema.bookAuthors)
            .set({ qualityProfileId: profileId })
            .where(eq(schema.bookAuthors.id, entityId))
            .returning();
          return updated.length > 0;
        }
      }
    },
  };
}