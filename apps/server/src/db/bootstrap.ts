import bcrypt from 'bcryptjs';
import { sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { ServerConfig } from '../config.js';
import type { Logger } from '../lib/logger.js';

/**
 * Creates the first admin user from ADMIN_USERNAME / ADMIN_PASSWORD when the
 * users table is empty. Skipped (with a warning) when no users exist but the
 * environment variables are not set.
 */
export async function bootstrapAdminUser(
  db: MediarrDb,
  config: ServerConfig,
  logger: Logger,
): Promise<void> {
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(schema.users);
  if (row && row.count > 0) return;

  if (!config.adminUsername || !config.adminPassword) {
    logger.warn(
      'No users exist. Set ADMIN_USERNAME and ADMIN_PASSWORD to create the first admin account.',
    );
    return;
  }

  const passwordHash = await bcrypt.hash(config.adminPassword, 10);
  await db
    .insert(schema.users)
    .values({ username: config.adminUsername, passwordHash, role: 'admin' });
  logger.warn(
    'Created initial admin user from environment variables. Sign in and rotate the password.',
  );
}

/** Name of the seeded default quality profile (issues #109, #37, #41, #45). */
export const DEFAULT_QUALITY_PROFILE_NAME = 'Any';

/**
 * The persistence surface the seed function needs. The shared per-module
 * profile store (quality-profiles/store.ts, issue #205) satisfies it
 * structurally — same row shape, same insert contract — so one seed
 * implementation serves all modules. The `qualities` allow-list differs
 * per module (resolution/source pairs for video, formats for music and
 * books), so the caller supplies it; the row type stays loose because the
 * jsonb column is untyped at this layer.
 */
interface DefaultProfileSeedStore {
  getDefault(): Promise<unknown>;
  getByName(name: string): Promise<unknown>;
  insert(row: {
    name: string;
    qualities: unknown[];
    upgradeAllowed: boolean;
    isDefault?: boolean;
  }): Promise<unknown>;
}

/**
 * Seeds one module's default "Any" quality profile (issues #109, #37, #41,
 * #45; shared table #205) when no profile is flagged as default in that
 * module. The #205 data migration carries existing installs' rows across
 * (defaults included), but a fresh install has nothing to copy and
 * generated SQL runs no module code — so, like bootstrapAdminUser, this
 * runs at startup. The default is the fallback for every
 * series/movie/artist/author whose qualityProfileId is null or points at
 * a deleted profile, and is protected from deletion.
 */
export async function bootstrapDefaultQualityProfile(
  store: DefaultProfileSeedStore,
  logger: Logger,
  qualities: unknown[],
): Promise<void> {
  if (await store.getDefault()) return;
  // A non-default profile already holding the name (in this module) would
  // violate the unique(module, name) constraint; that state can only come
  // from manual DB edits, so skip and warn instead of crashing startup.
  if (await store.getByName(DEFAULT_QUALITY_PROFILE_NAME)) {
    logger.warn(
      'No default quality profile exists but the name "Any" is taken; skipping seed.',
    );
    return;
  }
  await store.insert({
    name: DEFAULT_QUALITY_PROFILE_NAME,
    qualities,
    upgradeAllowed: true,
    isDefault: true,
  });
  logger.info('Seeded the default "Any" quality profile');
}