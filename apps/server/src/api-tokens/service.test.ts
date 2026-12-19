/**
 * Service-level tests for API tokens (issue #215): hash-at-rest, the
 * one-time plaintext, ownership guards, the per-user cap, and the
 * session-synthesis semantics that make tokens survive epoch bumps.
 * In-memory fakes — no Postgres, no Redis (same pattern as the user tests).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { API_TOKEN_LIMIT_PER_USER } from '@mediarr/shared';
import { DEFAULT_AUTH_EPOCH, type SessionStore } from '../auth/sessions.js';
import type { UserRow } from '../users/store.js';
import {
  API_TOKEN_DISPLAY_PREFIX_LENGTH,
  API_TOKEN_PREFIX,
  createApiTokenService,
  hashApiToken,
  newApiTokenPlaintext,
} from './service.js';
import type { ApiTokenRow, ApiTokenStore } from './store.js';

const USER_ID = randomUUID();
const OTHER_USER_ID = randomUUID();

function userRow(id: string, username: string, role: 'admin' | 'user'): UserRow {
  return {
    id,
    username,
    passwordHash: '$2b$10$notusedbytheseroutes',
    role,
    createdAt: new Date('2026-12-18T00:00:00Z'),
  };
}

/**
 * In-memory UserStore narrowed to the surface the token service consumes.
 * The rows array is held by reference so a test can mutate a user live —
 * that is exactly what the "role is a live lookup" case exercises.
 */
function fakeUserStore(rows: UserRow[]) {
  return {
    rows,
    async getById(id: string) {
      return rows.find((row) => row.id === id) ?? null;
    },
  };
}

function fakeSessionStore(): SessionStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
    },
    async del(key) {
      data.delete(key);
    },
  };
}

function tokenRow(
  userId: string,
  plaintext: string,
  overrides: Partial<ApiTokenRow> = {},
): ApiTokenRow {
  return {
    id: randomUUID(),
    userId,
    name: 'agent',
    tokenHash: hashApiToken(plaintext),
    tokenPrefix: plaintext.slice(0, API_TOKEN_DISPLAY_PREFIX_LENGTH),
    lastUsedAt: null,
    createdAt: new Date('2026-12-18T00:00:00Z'),
    ...overrides,
  };
}

/** In-memory ApiTokenStore; lastUsedWrites makes the throttle assertable. */
function fakeTokenStore(rows: ApiTokenRow[] = []): ApiTokenStore & {
  rows: ApiTokenRow[];
  lastUsedWrites: number;
} {
  const state = rows.map((row) => ({ ...row }));
  // The explicit annotation matters: setLastUsedAt references `store` from
  // inside its own initializer, which defeats contextual typing of the
  // object literal's method parameters.
  const store: ApiTokenStore & { rows: ApiTokenRow[]; lastUsedWrites: number } = {
    rows: state,
    lastUsedWrites: 0,
    async insert(inserted) {
      const created: ApiTokenRow = {
        ...inserted,
        id: randomUUID(),
        lastUsedAt: null,
        createdAt: new Date(),
      };
      state.push(created);
      return { ...created };
    },
    async listByUser(userId) {
      return state
        .filter((row) => row.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((row) => ({ ...row }));
    },
    async listAll() {
      return [...state]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((row) => ({ ...row }));
    },
    async countByUser(userId) {
      return state.filter((row) => row.userId === userId).length;
    },
    async getById(id) {
      return state.find((row) => row.id === id) ?? null;
    },
    async getByHash(tokenHash) {
      return state.find((row) => row.tokenHash === tokenHash) ?? null;
    },
    async setLastUsedAt(id, at) {
      store.lastUsedWrites += 1;
      const target = state.find((row) => row.id === id);
      if (target) {
        target.lastUsedAt = at;
      }
    },
    async remove(id) {
      const index = state.findIndex((row) => row.id === id);
      if (index === -1) {
        return false;
      }
      state.splice(index, 1);
      return true;
    },
  };
  return store;
}

function createService(
  tokenStore: ApiTokenStore,
  userRows: UserRow[] = [userRow(USER_ID, 'agent-owner', 'user')],
  sessionStore: SessionStore = fakeSessionStore(),
) {
  return {
    service: createApiTokenService({
      tokenStore,
      userStore: fakeUserStore(userRows),
      sessionStore,
    }),
    sessionStore,
  };
}

describe('hashApiToken / newApiTokenPlaintext', () => {
  it('hashes deterministically to a 64-char lowercase hex digest', () => {
    const first = hashApiToken('mdr_fixture');
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(hashApiToken('mdr_fixture')).toBe(first);
    expect(hashApiToken('mdr_fixture2')).not.toBe(first);
  });

  it('mints prefixed, unpadded base64url tokens that never repeat', () => {
    const first = newApiTokenPlaintext();
    const second = newApiTokenPlaintext();
    // "mdr_" + 32 bytes base64url (43 chars, unpadded).
    expect(first).toMatch(/^mdr_[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
  });
});

describe('create', () => {
  it('stores the SHA-256 digest and the display prefix, never the plaintext', async () => {
    const tokenStore = fakeTokenStore();
    const { service } = createService(tokenStore);

    const { token, plaintext } = await service.create(USER_ID, { name: 'claude-agent' });

    expect(token.name).toBe('claude-agent');
    expect(plaintext.startsWith(API_TOKEN_PREFIX)).toBe(true);
    expect(token.tokenPrefix).toBe(plaintext.slice(0, API_TOKEN_DISPLAY_PREFIX_LENGTH));
    const stored = tokenStore.rows[0];
    expect(stored?.tokenHash).toBe(hashApiToken(plaintext));
    expect(stored?.tokenHash).not.toContain(plaintext);
    // The DTO carries neither the hash nor the plaintext.
    expect(token).not.toHaveProperty('tokenHash');
    expect(JSON.stringify(token)).not.toContain(plaintext);
  });

  it('enforces the per-user cap with a static reason code', async () => {
    const seeded = Array.from({ length: API_TOKEN_LIMIT_PER_USER }, () =>
      tokenRow(USER_ID, newApiTokenPlaintext()),
    );
    const tokenStore = fakeTokenStore(seeded);
    const { service } = createService(tokenStore);

    await expect(service.create(USER_ID, { name: 'one-too-many' })).rejects.toMatchObject({
      status: 409,
      code: 'token_limit_reached',
    });
    expect(tokenStore.rows).toHaveLength(API_TOKEN_LIMIT_PER_USER);
  });

  it('counts the cap per user — another user\'s tokens do not consume it', async () => {
    const seeded = Array.from({ length: API_TOKEN_LIMIT_PER_USER }, () =>
      tokenRow(OTHER_USER_ID, newApiTokenPlaintext()),
    );
    const tokenStore = fakeTokenStore(seeded);
    const { service } = createService(tokenStore);

    const { token } = await service.create(USER_ID, { name: 'fine' });
    expect(token.name).toBe('fine');
  });
});

describe('list', () => {
  it('returns only the actor\'s tokens, newest first', async () => {
    const older = tokenRow(USER_ID, newApiTokenPlaintext(), {
      createdAt: new Date('2026-12-01T00:00:00Z'),
    });
    const newer = tokenRow(USER_ID, newApiTokenPlaintext(), {
      createdAt: new Date('2026-12-17T00:00:00Z'),
    });
    const foreign = tokenRow(OTHER_USER_ID, newApiTokenPlaintext());
    const { service } = createService(fakeTokenStore([older, foreign, newer]));

    const list = await service.list({ userId: USER_ID, role: 'user' }, 'own');
    expect(list.map((dto) => dto.id)).toEqual([newer.id, older.id]);
    expect(list[0]).not.toHaveProperty('tokenHash');
  });

  it('reserves scope=all for admins', async () => {
    const rows = [
      tokenRow(USER_ID, newApiTokenPlaintext()),
      tokenRow(OTHER_USER_ID, newApiTokenPlaintext()),
    ];
    const { service } = createService(fakeTokenStore(rows));

    await expect(
      service.list({ userId: USER_ID, role: 'user' }, 'all'),
    ).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    const all = await service.list({ userId: USER_ID, role: 'admin' }, 'all');
    expect(all).toHaveLength(2);
  });

  it('maps rows to DTOs with ISO timestamps and null lastUsedAt', async () => {
    const row = tokenRow(USER_ID, newApiTokenPlaintext(), {
      createdAt: new Date('2026-12-18T00:00:00Z'),
      lastUsedAt: new Date('2026-12-18T01:00:00Z'),
    });
    const { service } = createService(fakeTokenStore([row]));

    const [dto] = await service.list({ userId: USER_ID, role: 'user' }, 'own');
    expect(dto).toEqual({
      id: row.id,
      userId: USER_ID,
      name: 'agent',
      tokenPrefix: row.tokenPrefix,
      createdAt: '2026-12-18T00:00:00.000Z',
      lastUsedAt: '2026-12-18T01:00:00.000Z',
    });
  });
});

describe('revoke', () => {
  it('lets the owner delete their token and answers 404 for unknown ids', async () => {
    const row = tokenRow(USER_ID, newApiTokenPlaintext());
    const tokenStore = fakeTokenStore([row]);
    const { service } = createService(tokenStore);

    await service.revoke(row.id, { userId: USER_ID, role: 'user' });
    expect(tokenStore.rows).toHaveLength(0);
    await expect(
      service.revoke(randomUUID(), { userId: USER_ID, role: 'user' }),
    ).rejects.toMatchObject({ status: 404, code: 'not_found' });
  });

  it('forbids non-admins from revoking another user\'s token; admins may', async () => {
    const row = tokenRow(OTHER_USER_ID, newApiTokenPlaintext());
    const tokenStore = fakeTokenStore([row]);
    const { service } = createService(tokenStore);

    await expect(
      service.revoke(row.id, { userId: USER_ID, role: 'user' }),
    ).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    expect(tokenStore.rows).toHaveLength(1);
    await service.revoke(row.id, { userId: USER_ID, role: 'admin' });
    expect(tokenStore.rows).toHaveLength(0);
  });
});

describe('resolveSession', () => {
  it('returns null for unknown tokens', async () => {
    const { service } = createService(fakeTokenStore());
    expect(await service.resolveSession(newApiTokenPlaintext())).toBeNull();
  });

  it('returns null when the token\'s user is gone (cascade backstop)', async () => {
    const plaintext = newApiTokenPlaintext();
    const { service } = createService(fakeTokenStore([tokenRow(USER_ID, plaintext)]), []);
    expect(await service.resolveSession(plaintext)).toBeNull();
  });

  it('synthesizes a session from the live user row with the current epoch', async () => {
    const plaintext = newApiTokenPlaintext();
    const tokenStore = fakeTokenStore([tokenRow(USER_ID, plaintext)]);
    const sessionStore = fakeSessionStore();
    sessionStore.data.set(`auth-epoch:${USER_ID}`, '999');
    const owner = userRow(USER_ID, 'agent-owner', 'user');
    const service = createApiTokenService({
      tokenStore,
      userStore: fakeUserStore([owner]),
      sessionStore,
    });

    const session = await service.resolveSession(plaintext);
    expect(session).toMatchObject({
      userId: USER_ID,
      username: 'agent-owner',
      role: 'user',
      epoch: '999',
    });
    expect(typeof session?.createdAt).toBe('string');

    // The role is a live lookup, not a token property: promoting the user
    // shows up on the next request without reissuing the token.
    owner.role = 'admin';
    const promoted = await service.resolveSession(plaintext);
    expect(promoted?.role).toBe('admin');

    // The epoch is read fresh per request — a synthesized session is never
    // stale by construction, which is what makes tokens survive epoch bumps.
    sessionStore.data.set(`auth-epoch:${USER_ID}`, '1234');
    const rebumped = await service.resolveSession(plaintext);
    expect(rebumped?.epoch).toBe('1234');
  });

  it('defaults the synthesized epoch when the user has none', async () => {
    const plaintext = newApiTokenPlaintext();
    const { service } = createService(fakeTokenStore([tokenRow(USER_ID, plaintext)]));
    const session = await service.resolveSession(plaintext);
    expect(session?.epoch).toBe(DEFAULT_AUTH_EPOCH);
  });

  it('records last_used_at throttled to one write per hour', async () => {
    const plaintext = newApiTokenPlaintext();
    const fresh = tokenRow(USER_ID, plaintext);
    const tokenStore = fakeTokenStore([fresh]);
    const { service } = createService(tokenStore);

    await service.resolveSession(plaintext); // null lastUsedAt → writes
    expect(tokenStore.lastUsedWrites).toBe(1);
    await service.resolveSession(plaintext); // recent → no write
    expect(tokenStore.lastUsedWrites).toBe(1);

    // A marker older than the throttle window is stale again. Age the
    // store's own copy of the row — the fake snapshots on insert.
    const storedRow = tokenStore.rows[0];
    if (!storedRow) {
      throw new Error('expected the seeded token row');
    }
    storedRow.lastUsedAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await service.resolveSession(plaintext);
    expect(tokenStore.lastUsedWrites).toBe(2);
  });
});