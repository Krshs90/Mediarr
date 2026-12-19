import { createHash, randomBytes } from 'node:crypto';
import {
  API_TOKEN_LIMIT_PER_USER,
  type ApiTokenDto,
  type CreateApiTokenRequest,
  type CreateApiTokenResponse,
} from '@mediarr/shared';
import type { SessionData, SessionStore } from '../auth/sessions.js';
import { readAuthEpoch } from '../auth/sessions.js';
import type { UserStore } from '../users/store.js';
import type { ApiTokenRow, ApiTokenStore } from './store.js';

/** Static error codes only — never derived from user input. */
export class ApiTokenError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'ApiTokenError';
  }
}

/** Token shape: "mdr_" + 32 CSPRNG bytes, base64url (unpadded) — 47 chars. */
export const API_TOKEN_PREFIX = 'mdr_';
const TOKEN_RANDOM_BYTES = 32;
/** The display prefix is the plaintext token's first 8 characters. */
export const API_TOKEN_DISPLAY_PREFIX_LENGTH = 8;
/**
 * last_used_at write throttle. Agent polling would otherwise turn every
 * authenticated request into a write; an hour of granularity is plenty for
 * "which tokens are still in use" oversight.
 */
const LAST_USED_RECORD_INTERVAL_MS = 60 * 60 * 1000;

/**
 * SHA-256, not bcrypt: tokens are 256-bit machine secrets, so a fast
 * lookup hash is the correct tool (the digest is the DB lookup key) —
 * bcrypt stays reserved for low-entropy human passwords. No HMAC key is
 * needed at this entropy: a stolen database still cannot be brute-forced
 * against 2^256 possible tokens.
 */
export function hashApiToken(plaintext: string): string {
  return createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

export function newApiTokenPlaintext(): string {
  return `${API_TOKEN_PREFIX}${randomBytes(TOKEN_RANDOM_BYTES).toString('base64url')}`;
}

export function toApiTokenDto(row: ApiTokenRow): ApiTokenDto {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  };
}

export interface ApiTokenServiceDeps {
  tokenStore: ApiTokenStore;
  /**
   * Live user lookup: tokens carry no role or username of their own. Only
   * the id read is needed, so the dependency is narrowed (the full
   * UserStore satisfies it).
   */
  userStore: Pick<UserStore, 'getById'>;
  /** Epoch source for the sessions resolveSession synthesizes. */
  sessionStore: SessionStore;
}

export interface ApiTokenActor {
  userId: string;
  role: 'admin' | 'user';
}

export interface ApiTokenService {
  list(actor: ApiTokenActor, scope: 'own' | 'all'): Promise<ApiTokenDto[]>;
  create(userId: string, request: CreateApiTokenRequest): Promise<CreateApiTokenResponse>;
  revoke(id: string, actor: ApiTokenActor): Promise<void>;
  /**
   * Maps a plaintext bearer token to the session requireAuth installs
   * (issue #215). Null for unknown or revoked tokens, and for tokens whose
   * user is gone. The synthesized session carries the user's live role and
   * their CURRENT epoch — tokens deliberately survive password/role changes
   * and epoch bumps; only revocation or user deletion ends them.
   */
  resolveSession(plaintext: string): Promise<SessionData | null>;
}

export function createApiTokenService(deps: ApiTokenServiceDeps): ApiTokenService {
  return {
    async list(actor, scope) {
      if (scope === 'all' && actor.role !== 'admin') {
        throw new ApiTokenError(403, 'forbidden');
      }
      const rows =
        scope === 'all'
          ? await deps.tokenStore.listAll()
          : await deps.tokenStore.listByUser(actor.userId);
      return rows.map(toApiTokenDto);
    },

    async create(userId, request) {
      const count = await deps.tokenStore.countByUser(userId);
      if (count >= API_TOKEN_LIMIT_PER_USER) {
        throw new ApiTokenError(409, 'token_limit_reached');
      }
      const plaintext = newApiTokenPlaintext();
      const row = await deps.tokenStore.insert({
        userId,
        name: request.name,
        tokenHash: hashApiToken(plaintext),
        tokenPrefix: plaintext.slice(0, API_TOKEN_DISPLAY_PREFIX_LENGTH),
      });
      // The plaintext leaves the server exactly once, in this response.
      return { token: toApiTokenDto(row), plaintext };
    },

    async revoke(id, actor) {
      const row = await deps.tokenStore.getById(id);
      if (!row) {
        throw new ApiTokenError(404, 'not_found');
      }
      // Owners manage their own tokens; admins may revoke any (oversight).
      if (row.userId !== actor.userId && actor.role !== 'admin') {
        throw new ApiTokenError(403, 'forbidden');
      }
      await deps.tokenStore.remove(id);
    },

    async resolveSession(plaintext) {
      const row = await deps.tokenStore.getByHash(hashApiToken(plaintext));
      if (!row) {
        return null;
      }
      const user = await deps.userStore.getById(row.userId);
      if (!user) {
        // The FK cascade should make this unreachable; treat it as revoked.
        return null;
      }
      const stale =
        row.lastUsedAt === null ||
        Date.now() - row.lastUsedAt.getTime() >= LAST_USED_RECORD_INTERVAL_MS;
      if (stale) {
        await deps.tokenStore.setLastUsedAt(row.id, new Date());
      }
      // Reading the epoch fresh per request is what makes tokens survive
      // epoch bumps: a synthesized session is never stale by construction.
      const epoch = await readAuthEpoch(deps.sessionStore, user.id);
      return {
        userId: user.id,
        username: user.username,
        role: user.role,
        epoch,
        createdAt: new Date().toISOString(),
      };
    },
  };
}