import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { TvQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the movie quality-profile service (issue
 * #37) needs, so profile validation and movie assignment can be tested
 * without a live Postgres — same pattern as QualityProfileStore in
 * quality-profiles/store.ts (issue #109). `qualities` is raw jsonb — the
 * service validates the QUALITY shape because @mediarr/db doesn't depend
 * on @mediarr/shared.
 */
export interface MovieQualityProfileRow {
  id: string;
  name: string;
  isDefault: boolean;
  qualities: unknown;
  upgradeAllowed: boolean;
  createdAt: Date;
}

export interface MovieQualityProfileStore {
  list(): Promise<MovieQualityProfileRow[]>;
  getById(id: string): Promise<MovieQualityProfileRow | null>;
  getByName(name: string): Promise<MovieQualityProfileRow | null>;
  /** The seeded default profile ('Any'), or null when none is flagged. */
  getDefault(): Promise<MovieQualityProfileRow | null>;
  insert(row: {
    name: string;
    qualities: TvQuality[];
    upgradeAllowed: boolean;
    isDefault?: boolean;
  }): Promise<MovieQualityProfileRow>;
  update(
    id: string,
    patch: { name?: string; qualities?: TvQuality[]; upgradeAllowed?: boolean },
  ): Promise<MovieQualityProfileRow | null>;
  remove(id: string): Promise<boolean>;
  movieExists(movieId: string): Promise<boolean>;
  /** The assigned profile id; null means the movie falls back to the default. */
  getMovieQualityProfileId(movieId: string): Promise<string | null>;
  setMovieQualityProfileId(movieId: string, profileId: string | null): Promise<boolean>;
}

export function createMovieQualityProfileStore(db: MediarrDb): MovieQualityProfileStore {
  return {
    async list() {
      return db.select().from(schema.movieQualityProfiles);
    },
    async getById(id) {
      const [row] = await db
        .select()
        .from(schema.movieQualityProfiles)
        .where(eq(schema.movieQualityProfiles.id, id))
        .limit(1);
      return row ?? null;
    },
    async getByName(name) {
      const [row] = await db
        .select()
        .from(schema.movieQualityProfiles)
        .where(eq(schema.movieQualityProfiles.name, name))
        .limit(1);
      return row ?? null;
    },
    async getDefault() {
      const [row] = await db
        .select()
        .from(schema.movieQualityProfiles)
        .where(eq(schema.movieQualityProfiles.isDefault, true))
        .limit(1);
      return row ?? null;
    },
    async insert(row) {
      const [created] = await db.insert(schema.movieQualityProfiles).values(row).returning();
      if (!created) {
        throw new Error('Movie quality profile insert returned no row');
      }
      return created;
    },
    async update(id, patch) {
      const [updated] = await db
        .update(schema.movieQualityProfiles)
        .set(patch)
        .where(eq(schema.movieQualityProfiles.id, id))
        .returning();
      return updated ?? null;
    },
    async remove(id) {
      const deleted = await db
        .delete(schema.movieQualityProfiles)
        .where(eq(schema.movieQualityProfiles.id, id))
        .returning();
      return deleted.length > 0;
    },
    async movieExists(movieId) {
      const [row] = await db
        .select({ id: schema.movies.id })
        .from(schema.movies)
        .where(eq(schema.movies.id, movieId))
        .limit(1);
      return row !== undefined;
    },
    async getMovieQualityProfileId(movieId) {
      const [row] = await db
        .select({ qualityProfileId: schema.movies.qualityProfileId })
        .from(schema.movies)
        .where(eq(schema.movies.id, movieId))
        .limit(1);
      if (!row) return null;
      return row.qualityProfileId;
    },
    async setMovieQualityProfileId(movieId, profileId) {
      const updated = await db
        .update(schema.movies)
        .set({ qualityProfileId: profileId })
        .where(eq(schema.movies.id, movieId))
        .returning();
      return updated.length > 0;
    },
  };
}