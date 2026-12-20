import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Module visibility (#166) — the global hidden-module list: a
 * presentational preference stored server-side and applied to every user
 * (the issue's 2026-12-14 decision). Dot-namespaced settings key following
 * the convention the naming stores set (#111); a missing row means nothing
 * is hidden. Hiding gates nothing server-side — module routes, wanted
 * sweeps and sync jobs keep running for hidden modules; the web reads the
 * list to filter its navigation, dashboard cards and settings tabs.
 */
export const MODULE_HIDDEN_KEY = 'modules.hidden';

/**
 * Pure validation of a stored value — extracted so the corruption checks
 * are testable without a live Postgres (the store methods below are the
 * only other readers). A non-array or a non-string element means data
 * corruption, not user error (the download-import settings store's
 * posture).
 */
export function parseStoredHidden(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    throw new Error('Stored module visibility setting is not a string array');
  }
  return value;
}

export interface ModuleVisibilityStore {
  /** The stored hidden list; empty until the first PUT stores one. */
  getHidden(): Promise<string[]>;
  setHidden(hidden: string[]): Promise<void>;
}

export function createModuleVisibilityStore(db: MediarrDb): ModuleVisibilityStore {
  return {
    async getHidden() {
      const [row] = await db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, MODULE_HIDDEN_KEY))
        .limit(1);
      if (!row) {
        return [];
      }
      return parseStoredHidden(row.value);
    },

    async setHidden(hidden) {
      await db
        .insert(schema.settings)
        .values({ key: MODULE_HIDDEN_KEY, value: hidden })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: hidden, updatedAt: new Date() },
        });
    },
  };
}