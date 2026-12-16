import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { MusicQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the music quality-profile service (issue
 * #41) needs, so profile validation and artist assignment can be tested
 * without a live Postgres — same pattern as MovieQualityProfileStore in
 * movie-quality-profiles/store.ts (#37). `qualities` is raw jsonb — the
 * service validates the MUSIC_QUALITY shape because @mediarr/db doesn't
 * depend on @mediarr/shared.
 */
export interface MusicQualityProfileRow {
  id: string;
  name: string;
  isDefault: boolean;
  qualities: unknown;
  upgradeAllowed: boolean;
  createdAt: Date;
}

export interface MusicQualityProfileStore {
  list(): Promise<MusicQualityProfileRow[]>;
  getById(id: string): Promise<MusicQualityProfileRow | null>;
  getByName(name: string): Promise<MusicQualityProfileRow | null>;
  /** The seeded default profile ('Any'), or null when none is flagged. */
  getDefault(): Promise<MusicQualityProfileRow | null>;
  insert(row: {
    name: string;
    qualities: MusicQuality[];
    upgradeAllowed: boolean;
    isDefault?: boolean;
  }): Promise<MusicQualityProfileRow>;
  update(
    id: string,
    patch: { name?: string; qualities?: MusicQuality[]; upgradeAllowed?: boolean },
  ): Promise<MusicQualityProfileRow | null>;
  remove(id: string): Promise<boolean>;
  artistExists(artistId: string): Promise<boolean>;
  /** The assigned profile id; null means the artist falls back to the default. */
  getArtistQualityProfileId(artistId: string): Promise<string | null>;
  setArtistQualityProfileId(artistId: string, profileId: string | null): Promise<boolean>;
}

export function createMusicQualityProfileStore(db: MediarrDb): MusicQualityProfileStore {
  return {
    async list() {
      return db.select().from(schema.musicQualityProfiles);
    },
    async getById(id) {
      const [row] = await db
        .select()
        .from(schema.musicQualityProfiles)
        .where(eq(schema.musicQualityProfiles.id, id))
        .limit(1);
      return row ?? null;
    },
    async getByName(name) {
      const [row] = await db
        .select()
        .from(schema.musicQualityProfiles)
        .where(eq(schema.musicQualityProfiles.name, name))
        .limit(1);
      return row ?? null;
    },
    async getDefault() {
      const [row] = await db
        .select()
        .from(schema.musicQualityProfiles)
        .where(eq(schema.musicQualityProfiles.isDefault, true))
        .limit(1);
      return row ?? null;
    },
    async insert(row) {
      const [created] = await db.insert(schema.musicQualityProfiles).values(row).returning();
      if (!created) {
        throw new Error('Music quality profile insert returned no row');
      }
      return created;
    },
    async update(id, patch) {
      const [updated] = await db
        .update(schema.musicQualityProfiles)
        .set(patch)
        .where(eq(schema.musicQualityProfiles.id, id))
        .returning();
      return updated ?? null;
    },
    async remove(id) {
      const deleted = await db
        .delete(schema.musicQualityProfiles)
        .where(eq(schema.musicQualityProfiles.id, id))
        .returning();
      return deleted.length > 0;
    },
    async artistExists(artistId) {
      const [row] = await db
        .select({ id: schema.musicArtists.id })
        .from(schema.musicArtists)
        .where(eq(schema.musicArtists.id, artistId))
        .limit(1);
      return row !== undefined;
    },
    async getArtistQualityProfileId(artistId) {
      const [row] = await db
        .select({ qualityProfileId: schema.musicArtists.qualityProfileId })
        .from(schema.musicArtists)
        .where(eq(schema.musicArtists.id, artistId))
        .limit(1);
      if (!row) return null;
      return row.qualityProfileId;
    },
    async setArtistQualityProfileId(artistId, profileId) {
      const updated = await db
        .update(schema.musicArtists)
        .set({ qualityProfileId: profileId })
        .where(eq(schema.musicArtists.id, artistId))
        .returning();
      return updated.length > 0;
    },
  };
}