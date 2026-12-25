import type { Request, RequestHandler } from 'express';
import type { Redis } from 'ioredis';
import type { Logger } from './logger.js';

/**
 * Login throttling (issue #15): Redis-backed fixed-window counters per
 * client IP and per targeted username, plus an escalating lockout on the
 * username so sustained guessing meets exponentially longer waits. The
 * store is a minimal interface (same pattern as SessionStore in
 * auth/sessions.ts) so the decision logic is testable without a live
 * Redis; counters survive server restarts, unlike the old in-memory
 * express-rate-limit setup this replaces.
 */

const IP_KEY_PREFIX = 'login-throttle:ip:';
const USER_KEY_PREFIX = 'login-throttle:user:';
const LOCK_KEY_PREFIX = 'login-throttle:lock:';

/**
 * Increments a counter and gives it the window TTL if it has none. As one
 * script, the key can't expire or be deleted between the two steps, and a
 * counter that somehow lost its TTL gets one back on the next attempt. An
 * existing TTL is never extended: the window is fixed.
 */
const INCR_WITH_TTL_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return count
`;

/**
 * Decrements only a counter that exists and is above zero. A plain DECR would
 * create a missing key at -1 with no TTL, and a separate GET would race the
 * window expiring, so the check and the decrement run as one script. DECR
 * leaves the key's TTL alone.
 */
const DECR_IF_POSITIVE_SCRIPT = `
if tonumber(redis.call('GET', KEYS[1]) or '0') > 0 then
  redis.call('DECR', KEYS[1])
end
return 0
`;

export interface LoginThrottleStore {
  /**
   * Increments a counter, arming the window TTL when it has none. Must not
   * extend a TTL that is already running. Returns the new count.
   */
  incr(key: string, windowSeconds: number): Promise<number>;
  /**
   * Takes one off a counter without touching its TTL. Must do nothing when
   * the key is absent (its window expired) or already at zero.
   */
  decr(key: string): Promise<void>;
  /** Remaining TTL in seconds; -2 when the key is absent, -1 when persistent. */
  ttl(key: string): Promise<number>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
}

export function createRedisLoginThrottleStore(redis: Redis): LoginThrottleStore {
  return {
    async incr(key, windowSeconds) {
      return Number(await redis.eval(INCR_WITH_TTL_SCRIPT, 1, key, windowSeconds));
    },
    async decr(key) {
      await redis.eval(DECR_IF_POSITIVE_SCRIPT, 1, key);
    },
    async ttl(key) {
      return redis.ttl(key);
    },
    async set(key, value, ttlSeconds) {
      await redis.set(key, value, 'EX', ttlSeconds);
    },
    async del(key) {
      await redis.del(key);
    },
  };
}

export interface LoginThrottleOptions {
  windowSeconds: number;
  maxAttempts: number;
  lockoutBaseSeconds: number;
  lockoutMaxSeconds: number;
}

export interface LoginIdentity {
  ip: string;
  username: string;
}

export interface ThrottleDecision {
  allowed: boolean;
  /**
   * Seconds until an attempt can be accepted again; surfaced as the
   * Retry-After header.
   */
  retryAfterSeconds?: number;
  /** Which counter tripped; for logging only. */
  scope?: 'ip' | 'username';
}

function ipKey(ip: string): string {
  return `${IP_KEY_PREFIX}${ip}`;
}

function userKey(username: string): string {
  return `${USER_KEY_PREFIX}${username}`;
}

function lockKey(username: string): string {
  return `${LOCK_KEY_PREFIX}${username}`;
}

/**
 * Escalating lockout: the first attempt beyond the limit waits
 * lockoutBaseSeconds, each further attempt doubles it, capped at
 * lockoutMaxSeconds. The exponent is capped so absurd counter values
 * cannot produce Infinity arithmetic.
 */
export function lockoutSeconds(options: LoginThrottleOptions, attemptsBeyondLimit: number): number {
  const exponent = Math.min(Math.max(0, attemptsBeyondLimit - 1), 32);
  const seconds = options.lockoutBaseSeconds * 2 ** exponent;
  return Math.min(seconds, options.lockoutMaxSeconds);
}

/**
 * How long a locked-out username really has to wait. The lock can lapse while
 * the counter's window is still running, and an attempt made then is refused
 * and doubles the lock, so the wait is whichever of the two ends last.
 */
async function usernameWaitSeconds(
  store: LoginThrottleStore,
  username: string,
  lockSeconds: number,
): Promise<number> {
  return Math.max(lockSeconds, await store.ttl(userKey(username)));
}

export async function checkLoginThrottle(
  store: LoginThrottleStore,
  options: LoginThrottleOptions,
  identity: LoginIdentity,
): Promise<ThrottleDecision> {
  const lockedTtl = await store.ttl(lockKey(identity.username));
  if (lockedTtl !== -2) {
    return {
      allowed: false,
      scope: 'username',
      retryAfterSeconds: await usernameWaitSeconds(
        store,
        identity.username,
        lockedTtl > 0 ? lockedTtl : options.lockoutMaxSeconds,
      ),
    };
  }

  const ipAttempts = await store.incr(ipKey(identity.ip), options.windowSeconds);
  if (ipAttempts > options.maxAttempts) {
    const remaining = await store.ttl(ipKey(identity.ip));
    return {
      allowed: false,
      scope: 'ip',
      retryAfterSeconds: remaining > 0 ? remaining : options.windowSeconds,
    };
  }

  const userAttempts = await store.incr(userKey(identity.username), options.windowSeconds);
  if (userAttempts > options.maxAttempts) {
    const seconds = lockoutSeconds(options, userAttempts - options.maxAttempts);
    await store.set(lockKey(identity.username), '1', seconds);
    return {
      allowed: false,
      scope: 'username',
      retryAfterSeconds: await usernameWaitSeconds(store, identity.username, seconds),
    };
  }

  return { allowed: true };
}

/**
 * A successful login clears the account's counter and lock, so bursts of
 * typos don't accumulate against it. The IP counter only gets this attempt's
 * own increment back: successful logins never add up to a throttled address,
 * but failures against other usernames stay counted. Clearing it would let
 * anyone with one valid account reset the limit and keep guessing.
 */
export async function recordLoginSuccess(
  store: LoginThrottleStore,
  identity: LoginIdentity,
): Promise<void> {
  await store.decr(ipKey(identity.ip));
  await store.del(userKey(identity.username));
  await store.del(lockKey(identity.username));
}

/**
 * Username a login attempt targets, for the per-account counter. Case is
 * preserved because accounts are case-sensitive (`Admin` and `admin` can both
 * exist): folding it would let a login as one reset the other's counters.
 */
export function loginUserKey(req: Request): string {
  const body = req.body as { username?: unknown } | undefined;
  const username = typeof body?.username === 'string' ? body.username : 'unknown';
  return username.slice(0, 64);
}

export function loginIdentity(req: Request): LoginIdentity {
  return { ip: req.ip ?? 'unknown', username: loginUserKey(req) };
}

export interface LoginThrottleDeps {
  store: LoginThrottleStore;
  options: LoginThrottleOptions;
  logger: Logger;
}

export interface LoginThrottle {
  /**
   * Express middleware: answers throttled attempts with 429 + Retry-After.
   * Only POST requests count as attempts.
   */
  middleware: RequestHandler;
  /** Clears the username counters and uncounts the attempt for the IP. */
  recordSuccess(identity: LoginIdentity): Promise<void>;
}

export function createLoginThrottle(deps: LoginThrottleDeps): LoginThrottle {
  return {
    // Express 5 forwards rejections from async middleware to the error handler.
    middleware: async (req, res, _next) => {
      // Login is POST-only. Counting other methods would let any web page lock
      // its visitors out with a few cross-site GETs (image tags), which
      // originGuard lets through.
      if (req.method !== 'POST') {
        _next();
        return;
      }
      const identity = loginIdentity(req);
      const decision = await checkLoginThrottle(deps.store, deps.options, identity);
      if (!decision.allowed) {
        deps.logger.warn(
          {
            ip: identity.ip,
            username: identity.username,
            scope: decision.scope,
            retryAfterSeconds: decision.retryAfterSeconds,
          },
          'Login attempt throttled',
        );
        if (decision.retryAfterSeconds !== undefined) {
          res.set('Retry-After', String(decision.retryAfterSeconds));
        }
        res.status(429).json({ error: 'rate_limited' });
        return;
      }
      _next();
    },
    async recordSuccess(identity) {
      await recordLoginSuccess(deps.store, identity);
    },
  };
}