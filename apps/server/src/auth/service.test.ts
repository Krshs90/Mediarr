/**
 * Regression tests for issue #53 review finding A1: the login response must
 * not separate unknown usernames from wrong passwords, so the unknown-user
 * branch runs the same bcrypt comparison a wrong password would. The
 * comparison is spied on — timing assertions would be flaky.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import type { SessionData, SessionStore } from './sessions.js';

const { compare } = vi.hoisted(() => ({
  compare: vi.fn(async (_password: string, _hash: string) => false),
}));

vi.mock('bcryptjs', () => ({
  default: {
    compare,
  },
}));

const { loginUser } = await import('./service.js');

/** Minimal drizzle-chain stand-in: select().from().where().limit() → rows. */
function fakeDb(rows: Array<Record<string, unknown>>): MediarrDb {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => rows,
        }),
      }),
    }),
  } as unknown as MediarrDb;
}

/** In-memory SessionStore — the sessions.ts interface without Redis. */
function fakeSessionStore(): SessionStore & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    get: async (key) => entries.get(key) ?? null,
    set: async (key, value) => {
      entries.set(key, value);
    },
    del: async (key) => {
      entries.delete(key);
    },
  };
}

function userRow(): {
  id: string;
  username: string;
  passwordHash: string;
  role: 'admin';
  createdAt: Date;
} {
  return {
    id: 'user-1',
    username: 'admin',
    passwordHash: '$2b$10$realhashonlyforshapecheckxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    role: 'admin',
    createdAt: new Date('2026-12-18T00:00:00Z'),
  };
}

describe('loginUser timing equalizer (issue #53 finding A1)', () => {
  beforeEach(() => {
    compare.mockClear();
  });

  it('runs the bcrypt comparison against the fixed dummy hash for unknown users', async () => {
    const store = fakeSessionStore();

    const result = await loginUser(fakeDb([]), store, 'nobody', 'some-password');

    expect(result).toBeNull();
    expect(compare).toHaveBeenCalledTimes(1);
    expect(compare).toHaveBeenCalledWith('some-password', expect.stringMatching(/^\$2b\$10\$/));
    expect(store.entries.size).toBe(0);
  });

  it('compares the stored hash — not the dummy — for a known user with a wrong password', async () => {
    const row = userRow();

    const result = await loginUser(fakeDb([row]), fakeSessionStore(), 'admin', 'wrong-password');

    expect(result).toBeNull();
    expect(compare).toHaveBeenCalledTimes(1);
    expect(compare).toHaveBeenCalledWith('wrong-password', row.passwordHash);
  });

  it('creates the session on a correct password', async () => {
    const row = userRow();
    compare.mockResolvedValueOnce(true);
    const store = fakeSessionStore();

    const result = await loginUser(fakeDb([row]), store, 'admin', 'right-password');

    expect(result).not.toBeNull();
    expect(result?.user).toEqual({
      id: 'user-1',
      username: 'admin',
      role: 'admin',
      createdAt: '2026-12-18T00:00:00.000Z',
    });
    expect(result?.token).toMatch(/^[0-9a-f]{64}$/);
    const session = JSON.parse(store.entries.get(`session:${result?.token}`) ?? 'null') as SessionData;
    expect(session).toMatchObject({
      userId: 'user-1',
      username: 'admin',
      role: 'admin',
      epoch: '0',
    });
  });
});