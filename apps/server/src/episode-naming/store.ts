import { eq } from 'drizzle-orm';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';

/**
 * Minimal persistence surface the episode-naming service (issue #111)
 * needs — the first consumer of the generic `settings` table, so the
 * key convention is set here: dot-namespaced by module, letting future
 * media types add their own settings without collisions. This feature
 * owns 'tv.episode-naming-format'. Same test seam as QualityProfileStore
 * in quality-profiles/store.ts.
 */
export const EPISODE_NAMING_FORMAT_KEY = 'tv.episode-naming-format';

/** One tracked episode, joined for preview rendering (issue #111). */
export interface EpisodeNamingPreviewRow {
  episodeId: string;
  seriesTitle: string;
  seasonNumber: number;
  /** Text episode number per the tv_episodes contract: "5" or "5-6". */
  episodeNumber: string;
  title: string | null;
  /** The series' folder on disk; null until a root folder assigns one. */
  seriesPath: string | null;
}

export interface EpisodeNamingStore {
  /** The stored format, or null when nothing was ever PUT. */
  getFormat(): Promise<string | null>;
  setFormat(format: string): Promise<void>;
  getEpisodePreviewRow(episodeId: string): Promise<EpisodeNamingPreviewRow | null>;
}

export function createEpisodeNamingStore(db: MediarrDb): EpisodeNamingStore {
  return {
    async getFormat() {
      const [row] = await db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, EPISODE_NAMING_FORMAT_KEY))
        .limit(1);
      if (!row) {
        return null;
      }
      // The value is jsonb and only this service writes it, so a
      // non-string means data corruption, not user error.
      if (typeof row.value !== 'string') {
        throw new StoredDataError(
          `invalid_setting.${EPISODE_NAMING_FORMAT_KEY}`,
          'Stored episode-naming format is not a string',
        );
      }
      return row.value;
    },

    async setFormat(format) {
      await db
        .insert(schema.settings)
        .values({ key: EPISODE_NAMING_FORMAT_KEY, value: format })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: format, updatedAt: new Date() },
        });
    },

    async getEpisodePreviewRow(episodeId) {
      const [row] = await db
        .select({
          episodeId: schema.tvEpisodes.id,
          seriesTitle: schema.tvSeries.title,
          seasonNumber: schema.tvSeasons.seasonNumber,
          episodeNumber: schema.tvEpisodes.episodeNumber,
          title: schema.tvEpisodes.title,
          seriesPath: schema.tvSeries.path,
        })
        .from(schema.tvEpisodes)
        .innerJoin(schema.tvSeasons, eq(schema.tvEpisodes.seasonId, schema.tvSeasons.id))
        .innerJoin(schema.tvSeries, eq(schema.tvSeasons.seriesId, schema.tvSeries.id))
        .where(eq(schema.tvEpisodes.id, episodeId))
        .limit(1);
      return row ?? null;
    },
  };
}