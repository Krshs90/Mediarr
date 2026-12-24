import { eq } from 'drizzle-orm';
import {
  DOWNLOAD_IMPORT_FILE_MODE_PATTERN,
  DOWNLOAD_IMPORT_MODE,
  type DownloadImportMode,
  type DownloadImportSettings,
} from '@mediarr/shared';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';

/**
 * Download-import settings (#32) — the first settings-table consumers
 * outside a module namespace: these govern the GLOBAL download→library
 * pipeline, so the keys are dot-namespaced under 'download.' following
 * the convention the naming stores set (#111). Ownership/chown is
 * deliberately absent — it needs root and uid configuration and follows
 * as its own issue.
 */
export const DOWNLOAD_IMPORT_MODE_KEY = 'download.import-mode';
export const DOWNLOAD_IMPORT_FILE_MODE_KEY = 'download.import-file-mode';

/** hardlink keeps the download in the client so seeding continues — the default posture. */
export const DEFAULT_DOWNLOAD_IMPORT_MODE: DownloadImportMode = 'hardlink';

/**
 * Pure validation of a stored value — extracted so the corruption checks
 * are testable without a live Postgres (the store methods below are the
 * only other readers).
 */
export function parseStoredMode(value: string | null): DownloadImportMode {
  if (value === null) {
    return DEFAULT_DOWNLOAD_IMPORT_MODE;
  }
  const parsed = DOWNLOAD_IMPORT_MODE.safeParse(value);
  if (!parsed.success) {
    throw new StoredDataError(
      `invalid_setting.${DOWNLOAD_IMPORT_MODE_KEY}`,
      'Stored download import mode is invalid',
    );
  }
  return parsed.data;
}

export function parseStoredFileMode(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  if (!DOWNLOAD_IMPORT_FILE_MODE_PATTERN.test(value)) {
    throw new StoredDataError(
      `invalid_setting.${DOWNLOAD_IMPORT_FILE_MODE_KEY}`,
      'Stored download import file mode is invalid',
    );
  }
  return value;
}

export interface DownloadImportSettingsStore {
  /** Effective settings: stored values, or defaults for unset keys. */
  getSettings(): Promise<DownloadImportSettings>;
  setMode(mode: DownloadImportMode): Promise<void>;
  /** A null file mode removes the stored setting (permissions stay untouched). */
  setFileMode(fileMode: string | null): Promise<void>;
}

export function createDownloadImportSettingsStore(db: MediarrDb): DownloadImportSettingsStore {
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
    // means data corruption, not user error (the naming stores' posture).
    if (typeof row.value !== 'string') {
      throw new StoredDataError(
        `invalid_setting.${key}`,
        `Stored ${key} setting is not a string`,
      );
    }
    return row.value;
  }

  return {
    async getSettings() {
      const storedMode = await readString(DOWNLOAD_IMPORT_MODE_KEY);
      const storedFileMode = await readString(DOWNLOAD_IMPORT_FILE_MODE_KEY);
      return {
        mode: parseStoredMode(storedMode),
        fileMode: parseStoredFileMode(storedFileMode),
      };
    },

    async setMode(mode) {
      await db
        .insert(schema.settings)
        .values({ key: DOWNLOAD_IMPORT_MODE_KEY, value: mode })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: mode, updatedAt: new Date() },
        });
    },

    async setFileMode(fileMode) {
      if (fileMode === null) {
        await db
          .delete(schema.settings)
          .where(eq(schema.settings.key, DOWNLOAD_IMPORT_FILE_MODE_KEY));
        return;
      }
      await db
        .insert(schema.settings)
        .values({ key: DOWNLOAD_IMPORT_FILE_MODE_KEY, value: fileMode })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: fileMode, updatedAt: new Date() },
        });
    },
  };
}