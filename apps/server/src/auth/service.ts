import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { UserDto } from '@mediarr/shared';
import type { SessionStore } from './sessions.js';
import { createSession, readAuthEpoch } from './sessions.js';

/**
 * Fixed bcryptjs cost-10 hash of 'mediarr-login-timing-equalizer' — never a
 * credential. The unknown-user branch compares against it so a missing
 * account costs the same bcrypt work as a wrong password (issue #53 review
 * finding A1). If the hashing cost ever changes, this constant changes too.
 */
const DUMMY_PASSWORD_HASH = '$2b$10$l38M3Gyb0IkX45j0G/alvuSXRnBY.sUq1XyAR8lSvTJbn3Ew685wO';

export function toUserDto(user: typeof schema.users.$inferSelect): UserDto {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
  };
}

/**
 * Verifies credentials and, on success, creates a Redis-backed session.
 * Returns null for unknown users and wrong passwords alike, and runs the
 * same bcrypt work for both (issue #53 review finding A1), so neither the
 * response nor its timing separates the two cases.
 */
export async function loginUser(
  db: MediarrDb,
  store: SessionStore,
  username: string,
  password: string,
): Promise<{ token: string; user: UserDto } | null> {
  const [user] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.username, username))
    .limit(1);
  if (!user) {
    // Constant-work equalizer: the comparison a wrong password would get,
    // so an unknown username does not answer faster than a valid one.
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    return null;
  }

  const passwordMatches = await bcrypt.compare(password, user.passwordHash);
  if (!passwordMatches) return null;

  // Stamp the session with the user's current auth epoch so a later bump
  // (password change, role change, user delete) invalidates it (issue #16).
  const epoch = await readAuthEpoch(store, user.id);
  const { token } = await createSession(store, {
    userId: user.id,
    username: user.username,
    role: user.role,
    epoch,
  });
  return { token, user: toUserDto(user) };
}