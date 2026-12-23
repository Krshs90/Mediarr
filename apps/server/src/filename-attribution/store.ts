import { eq } from 'drizzle-orm';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';

/**
 * Persistence for the filename→series attribution opt-in (issue #98,
 * sub-issue #119). Same dot-namespaced settings-key convention as
 * EPISODE_NAMING_FORMAT_KEY; default off — a missing row means the
 * import behaves exactly as before the option existed. Per-root-folder
 * scoping is deferred to M10 when root folders gain series paths.
 */
export const FILENAME_ATTRIBUTION_KEY = 'tv.filename-series-attribution';

export interface FilenameAttributionStore {
  /** The stored opt-in, false until the first PUT stores one. */
  getEnabled(): Promise<boolean>;
  setEnabled(enabled: boolean): Promise<void>;
}

export function createFilenameAttributionStore(db: MediarrDb): FilenameAttributionStore {
  return {
    async getEnabled() {
      const [row] = await db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, FILENAME_ATTRIBUTION_KEY))
        .limit(1);
      if (!row) {
        return false;
      }
      // The value is jsonb and only this service writes it, so a
      // non-boolean means data corruption, not user error.
      if (typeof row.value !== 'boolean') {
        throw new StoredDataError(
          `invalid_setting.${FILENAME_ATTRIBUTION_KEY}`,
          'Stored filename-attribution setting is not a boolean',
        );
      }
      return row.value;
    },

    async setEnabled(enabled) {
      await db
        .insert(schema.settings)
        .values({ key: FILENAME_ATTRIBUTION_KEY, value: enabled })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: enabled, updatedAt: new Date() },
        });
    },
  };
}