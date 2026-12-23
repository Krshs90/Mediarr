import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import type { Logger } from './logger.js';
import {
  checkLoginThrottle,
  createLoginThrottle,
  lockoutSeconds,
  loginUserKey,
  recordLoginSuccess,
  type LoginIdentity,
  type LoginThrottleOptions,
  type LoginThrottleStore,
} from './login-throttle.js';

/**
 * In-memory store with manual TTL control: no clock simulation, tests move
 * time by deleting the exact key they mean to expire. Key prefixes are part
 * of the module's contract, so they appear as literals here on purpose.
 */
function createFakeStore(): LoginThrottleStore & {
  keys: Map<string, { value: string; ttl: number }>;
} {
  const keys = new Map<string, { value: string; ttl: number }>();
  return {
    keys,
    async incr(key, windowSeconds) {
      const entry = keys.get(key);
      if (!entry) {
        keys.set(key, { value: '1', ttl: windowSeconds });
        return 1;
      }
      const count = Number(entry.value) + 1;
      entry.value = String(count);
      return count;
    },
    async ttl(key) {
      return keys.get(key)?.ttl ?? -2;
    },
    async set(key, value, ttlSeconds) {
      keys.set(key, { value, ttl: ttlSeconds });
    },
    async del(key) {
      keys.delete(key);
    },
  };
}

const OPTIONS: LoginThrottleOptions = {
  windowSeconds: 900,
  maxAttempts: 3,
  lockoutBaseSeconds: 60,
  lockoutMaxSeconds: 3600,
};

function identity(ip: string, username = 'admin'): LoginIdentity {
  return { ip, username };
}

describe('loginUserKey', () => {
  it('extracts the targeted username with its case preserved', () => {
    const req = { body: { username: 'Admin' } } as unknown as Request;
    expect(loginUserKey(req)).toBe('Admin');
  });

  it('caps the key length', () => {
    const req = { body: { username: 'x'.repeat(100) } } as unknown as Request;
    expect(loginUserKey(req)).toHaveLength(64);
  });

  it('falls back to "unknown" for missing or malformed usernames', () => {
    expect(loginUserKey({ body: { username: 42 } } as unknown as Request)).toBe('unknown');
    expect(loginUserKey({ body: undefined } as unknown as Request)).toBe('unknown');
    expect(loginUserKey({} as unknown as Request)).toBe('unknown');
  });
});

describe('lockoutSeconds', () => {
  it('doubles per attempt beyond the limit and caps at the maximum', () => {
    expect(lockoutSeconds(OPTIONS, 1)).toBe(60);
    expect(lockoutSeconds(OPTIONS, 2)).toBe(120);
    expect(lockoutSeconds(OPTIONS, 3)).toBe(240);
    expect(lockoutSeconds(OPTIONS, 20)).toBe(OPTIONS.lockoutMaxSeconds);
    // Defensive: absurd counters must not produce Infinity arithmetic.
    expect(lockoutSeconds(OPTIONS, 10_000)).toBe(OPTIONS.lockoutMaxSeconds);
  });
});

describe('checkLoginThrottle', () => {
  it('allows attempts up to the limit', async () => {
    const store = createFakeStore();
    for (let attempt = 1; attempt <= OPTIONS.maxAttempts; attempt += 1) {
      const decision = await checkLoginThrottle(store, OPTIONS, identity('10.0.0.1'));
      expect(decision.allowed).toBe(true);
    }
  });

  it('throttles an IP flood with the remaining window as Retry-After', async () => {
    const store = createFakeStore();
    for (let attempt = 1; attempt <= OPTIONS.maxAttempts; attempt += 1) {
      await checkLoginThrottle(store, OPTIONS, identity('10.0.0.1'));
    }
    const decision = await checkLoginThrottle(store, OPTIONS, identity('10.0.0.1'));
    expect(decision.allowed).toBe(false);
    expect(decision.scope).toBe('ip');
    expect(decision.retryAfterSeconds).toBe(OPTIONS.windowSeconds);
  });

  it('locks the username with escalating waits when many IPs guess one account', async () => {
    const store = createFakeStore();
    // Different IPs per attempt: only the per-username counter accumulates.
    for (let attempt = 1; attempt <= OPTIONS.maxAttempts; attempt += 1) {
      const decision = await checkLoginThrottle(store, OPTIONS, identity(`10.0.0.${attempt}`));
      expect(decision.allowed).toBe(true);
    }
    const fourth = await checkLoginThrottle(store, OPTIONS, identity('10.0.0.99'));
    expect(fourth).toMatchObject({ allowed: false, scope: 'username', retryAfterSeconds: 60 });

    // While locked, no further counting happens and the lock is reported.
    const duringLock = await checkLoginThrottle(store, OPTIONS, identity('10.0.0.98'));
    expect(duringLock).toMatchObject({ allowed: false, scope: 'username', retryAfterSeconds: 60 });

    // After the lock lapses but the window is still active, the next attempt
    // re-locks with a doubled wait.
    store.keys.delete('login-throttle:lock:admin');
    const afterLock = await checkLoginThrottle(store, OPTIONS, identity('10.0.0.97'));
    expect(afterLock).toMatchObject({ allowed: false, scope: 'username', retryAfterSeconds: 120 });
  });

  it('a successful login clears the counters for the attempt', async () => {
    const store = createFakeStore();
    const who = identity('10.0.0.5');
    await checkLoginThrottle(store, OPTIONS, who);
    await checkLoginThrottle(store, OPTIONS, who);
    expect(store.keys.size).toBeGreaterThan(0);
    await recordLoginSuccess(store, who);
    expect(store.keys.size).toBe(0);
    // A fresh window starts after the reset.
    const decision = await checkLoginThrottle(store, OPTIONS, who);
    expect(decision.allowed).toBe(true);
  });
});

describe('createLoginThrottle middleware', () => {
  function fakeRes() {
    const json = vi.fn();
    const headers = new Map<string, string>();
    const state = { status: 0 };
    const res = {
      set(name: string, value: string) {
        headers.set(name, value);
        return res;
      },
      status(code: number) {
        state.status = code;
        return { json };
      },
      json,
    };
    return { res: res as unknown as Response, json, headers, state };
  }

  it('calls next and stays quiet when the attempt is allowed', async () => {
    const store = createFakeStore();
    const warn = vi.fn();
    const throttle = createLoginThrottle({ store, options: OPTIONS, logger: { warn } as unknown as Logger });
    const next = vi.fn();
    const req = { ip: '10.0.0.1', body: { username: 'Admin' } } as unknown as Request;
    const { res, json } = fakeRes();

    await throttle.middleware(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
    expect(json).not.toHaveBeenCalled();
  });

  it('answers 429 with Retry-After and a warn log when throttled', async () => {
    const store = createFakeStore();
    // Pre-trip the username counter past the limit.
    await store.incr('login-throttle:user:admin', OPTIONS.windowSeconds);
    await store.incr('login-throttle:user:admin', OPTIONS.windowSeconds);
    await store.incr('login-throttle:user:admin', OPTIONS.windowSeconds);
    const warn = vi.fn();
    const throttle = createLoginThrottle({ store, options: OPTIONS, logger: { warn } as unknown as Logger });
    const next = vi.fn();
    const req = { ip: '10.0.0.2', body: { username: 'admin' } } as unknown as Request;
    const { res, json, headers, state } = fakeRes();

    await throttle.middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(state.status).toBe(429);
    expect(headers.get('Retry-After')).toBe('60');
    expect(json).toHaveBeenCalledWith({ error: 'rate_limited' });
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[1]).toBe('Login attempt throttled');
  });

  it('recordSuccess clears the stored counters', async () => {
    const store = createFakeStore();
    const warn = vi.fn();
    const throttle = createLoginThrottle({ store, options: OPTIONS, logger: { warn } as unknown as Logger });
    await store.incr('login-throttle:user:admin', OPTIONS.windowSeconds);
    await store.set('login-throttle:lock:admin', '1', 60);
    await throttle.recordSuccess({ ip: '10.0.0.3', username: 'admin' });
    expect(store.keys.has('login-throttle:user:admin')).toBe(false);
    expect(store.keys.has('login-throttle:lock:admin')).toBe(false);
  });
});