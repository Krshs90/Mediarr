import bcrypt from 'bcryptjs';
import { sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { allQualities, type TvQuality } from '@mediarr/shared';
import type { ServerConfig } from '../config.js';
import type { Logger } from '../lib/logger.js';
import type { QualityProfileStore } from '../quality-profiles/store.js';
import type { MovieQualityProfileStore } from '../movie-quality-profiles/store.js';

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

/** Name of the seeded default quality profile (issues #109, #37). */
export const DEFAULT_QUALITY_PROFILE_NAME = 'Any';

/**
 * The persistence surface the seed functions need. Both profile stores
 * (TV #109, movies #37) satisfy it structurally — same row shape, same
 * insert contract — so one seed implementation serves both modules.
 */
interface DefaultProfileSeedStore {
  getDefault(): Promise<unknown>;
  getByName(name: string): Promise<unknown>;
  insert(row: {
    name: string;
    qualities: TvQuality[];
    upgradeAllowed: boolean;
    isDefault?: boolean;
  }): Promise<unknown>;
}

/**
 * Seeds the default "Any" quality profile (issues #109, #37) when no
 * profile is flagged as default. The migration cannot seed data (generated
 * SQL is never hand-edited), so — like bootstrapAdminUser — this runs at
 * startup. The default is the fallback for every series/movie whose
 * qualityProfileId is null or points at a deleted profile, and is
 * protected from deletion.
 */
async function seedDefaultQualityProfile(
  store: DefaultProfileSeedStore,
  logger: Logger,
): Promise<void> {
  if (await store.getDefault()) return;
  // A non-default profile already holding the name would violate the unique
  // constraint; that state can only come from manual DB edits, so skip and
  // warn instead of crashing startup.
  if (await store.getByName(DEFAULT_QUALITY_PROFILE_NAME)) {
    logger.warn(
      'No default quality profile exists but the name "Any" is taken; skipping seed.',
    );
    return;
  }
  await store.insert({
    name: DEFAULT_QUALITY_PROFILE_NAME,
    qualities: allQualities(),
    upgradeAllowed: true,
    isDefault: true,
  });
  logger.info('Seeded the default "Any" quality profile');
}

export async function bootstrapDefaultQualityProfile(
  store: Pick<QualityProfileStore, 'getDefault' | 'getByName' | 'insert'>,
  logger: Logger,
): Promise<void> {
  await seedDefaultQualityProfile(store, logger);
}

/** Seeds the movies module's default "Any" profile (issue #37). */
export async function bootstrapDefaultMovieQualityProfile(
  store: Pick<MovieQualityProfileStore, 'getDefault' | 'getByName' | 'insert'>,
  logger: Logger,
): Promise<void> {
  await seedDefaultQualityProfile(store, logger);
}