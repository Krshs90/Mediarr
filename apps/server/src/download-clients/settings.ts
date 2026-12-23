import { eq, inArray } from 'drizzle-orm';
import { ROOT_FOLDER_MODULE, type DownloadAcquisitionDefaults, type RootFolderModule } from '@mediarr/shared';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';

/**
 * Acquisition defaults (#33) — which download client each module grabs
 * through by default, and the category grabs tag torrents with. Stored in
 * the generic settings table under dot-namespaced keys following the
 * download-import settings precedent (#32): one setting per key, partial
 * updates delete the key to restore the default.
 */
export const DOWNLOAD_DEFAULT_CLIENT_KEY_PREFIX = 'download.default-client.';
export const DOWNLOAD_CATEGORY_KEY_PREFIX = 'download.category.';

export function defaultClientKey(moduleId: RootFolderModule): string {
  return `${DOWNLOAD_DEFAULT_CLIENT_KEY_PREFIX}${moduleId}`;
}

export function categoryKey(moduleId: RootFolderModule): string {
  return `${DOWNLOAD_CATEGORY_KEY_PREFIX}${moduleId}`;
}

/**
 * The default category for a module: the module id itself. It classifies
 * back to the module in the import pipeline's map (#32), so an unset
 * default is always importable.
 */
export function defaultCategoryFor(moduleId: RootFolderModule): string {
  return moduleId;
}

export interface DownloadDefaultsStore {
  /** Effective settings: stored values, module-id category defaults for
   *  unset categories, null for unset default clients. */
  getDefaults(): Promise<DownloadAcquisitionDefaults>;
  /** A null client id deletes the stored default (no default). */
  setDefaultClient(moduleId: RootFolderModule, clientId: string | null): Promise<void>;
  /** A null category deletes the stored value (the module-id default returns). */
  setCategory(moduleId: RootFolderModule, category: string | null): Promise<void>;
  /** Drops default-client references to a deleted client, so the effective
   *  view never points at a row that is gone. */
  clearClientReferences(clientId: string): Promise<void>;
}

export function createDownloadDefaultsStore(db: MediarrDb): DownloadDefaultsStore {
  async function readString(key: string): Promise<string | null> {
    const [row] = await db
      .select({ value: schema.settings.value })
      .from(schema.settings)
      .where(eq(schema.settings.key, key))
      .limit(1);
    if (!row) {
      return null;
    }
    // The value is jsonb and only this store writes it, so a non-string
    // means data corruption, not user error (the download-import store's
    // posture).
    if (typeof row.value !== 'string') {
      throw new StoredDataError(
        `invalid_setting.${key}`,
        `Stored ${key} setting is not a string`,
      );
    }
    return row.value;
  }

  async function writeOrNull(key: string, value: string | null): Promise<void> {
    if (value === null) {
      await db.delete(schema.settings).where(eq(schema.settings.key, key));
      return;
    }
    await db
      .insert(schema.settings)
      .values({ key, value })
      .onConflictDoUpdate({
        target: schema.settings.key,
        set: { value, updatedAt: new Date() },
      });
  }

  return {
    async getDefaults() {
      const defaultClients: DownloadAcquisitionDefaults['defaultClients'] = {
        tv: null,
        movies: null,
        music: null,
        books: null,
      };
      const categories: DownloadAcquisitionDefaults['categories'] = {
        tv: defaultCategoryFor('tv'),
        movies: defaultCategoryFor('movies'),
        music: defaultCategoryFor('music'),
        books: defaultCategoryFor('books'),
      };
      for (const moduleId of ROOT_FOLDER_MODULE.options) {
        // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by ROOT_FOLDER_MODULE options
        defaultClients[moduleId] = await readString(defaultClientKey(moduleId));
        // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by ROOT_FOLDER_MODULE options
        categories[moduleId] = (await readString(categoryKey(moduleId))) ?? defaultCategoryFor(moduleId);
      }
      return { defaultClients, categories };
    },

    async setDefaultClient(moduleId, clientId) {
      await writeOrNull(defaultClientKey(moduleId), clientId);
    },

    async setCategory(moduleId, category) {
      await writeOrNull(categoryKey(moduleId), category);
    },

    async clearClientReferences(clientId) {
      // The settings table is small (tens of rows); reading it beats a
      // jsonb-equality query for a cleanup that runs once per client delete.
      const rows = await db
        .select({ key: schema.settings.key, value: schema.settings.value })
        .from(schema.settings);
      const stale = rows
        .filter(
          (row) =>
            row.key.startsWith(DOWNLOAD_DEFAULT_CLIENT_KEY_PREFIX) && row.value === clientId,
        )
        .map((row) => row.key);
      if (stale.length > 0) {
        await db.delete(schema.settings).where(inArray(schema.settings.key, stale));
      }
    },
  };
}