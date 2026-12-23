import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgres://mediarr:mediarr@localhost:5432/mediarr'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  // Reverse proxies between the client and the server, the bundled nginx
  // included. req.ip, which login throttling keys on, is read this many
  // entries from the end of X-Forwarded-For. Too low and every user shares
  // the outer proxy's address; too high and clients can forge theirs.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(1).default(1),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
  LOGIN_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(10).default(900),
  // Escalating username lockout (issue #15): the first attempt beyond
  // LOGIN_RATE_LIMIT_MAX waits this long, each further attempt doubles it,
  // capped at LOGIN_LOCKOUT_MAX_SECONDS.
  LOGIN_LOCKOUT_BASE_SECONDS: z.coerce.number().int().min(1).default(60),
  LOGIN_LOCKOUT_MAX_SECONDS: z.coerce.number().int().min(1).default(3600),
  ADMIN_USERNAME: z.string().min(3).max(64).optional(),
  ADMIN_PASSWORD: z.string().min(8).max(1024).optional(),
  // 32-byte key as hex, used to encrypt stored media-server credentials (M2).
  CREDENTIAL_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'CREDENTIAL_KEY must be 64 hex characters (openssl rand -hex 32)')
    .optional(),
  // TMDB API key (v3 key or v4 read token) for TV metadata lookups
  // (issue #23). Optional: without it the TV module's metadata routes answer
  // provider_not_configured. An empty value counts as unset — compose always
  // exports the variable.
  TMDB_API_KEY: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().min(1).max(256).optional(),
  ),
});

export interface ServerConfig {
  nodeEnv: 'development' | 'production' | 'test';
  port: number;
  databaseUrl: string;
  redisUrl: string;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
  trustProxyHops: number;
  loginRateLimitMax: number;
  loginRateLimitWindowSeconds: number;
  loginLockoutBaseSeconds: number;
  loginLockoutMaxSeconds: number;
  adminUsername?: string;
  adminPassword?: string;
  credentialKey?: string;
  tmdbApiKey?: string;
}

export class ConfigValidationError extends Error {
  constructor(readonly problems: string[]) {
    super('Invalid environment configuration');
    this.name = 'ConfigValidationError';
  }
}

// Startup prints one line per invalid variable (issue #288), and
// docs/configuration.md promises the CREDENTIAL_KEY rejection includes the
// fix. The lines are hand-written constants selected by variable name
// through control flow — never zod issue text and never the invalid values
// themselves, so no env-derived string ever reaches a log in clear text.
// Keep in sync with EnvSchema.
function fixHintFor(variable: string): string {
  switch (variable) {
    case 'NODE_ENV':
      return 'NODE_ENV: must be one of development, production, or test';
    case 'PORT':
      return 'PORT: must be an integer between 1 and 65535';
    case 'DATABASE_URL':
      return 'DATABASE_URL: must be a non-empty connection URL';
    case 'REDIS_URL':
      return 'REDIS_URL: must be a non-empty connection URL';
    case 'LOG_LEVEL':
      return 'LOG_LEVEL: must be one of fatal, error, warn, info, debug, or trace';
    case 'TRUST_PROXY_HOPS':
      return 'TRUST_PROXY_HOPS: must be an integer of at least 1';
    case 'LOGIN_RATE_LIMIT_MAX':
      return 'LOGIN_RATE_LIMIT_MAX: must be an integer of at least 1';
    case 'LOGIN_RATE_LIMIT_WINDOW_SECONDS':
      return 'LOGIN_RATE_LIMIT_WINDOW_SECONDS: must be an integer of at least 10';
    case 'LOGIN_LOCKOUT_BASE_SECONDS':
      return 'LOGIN_LOCKOUT_BASE_SECONDS: must be an integer of at least 1';
    case 'LOGIN_LOCKOUT_MAX_SECONDS':
      return 'LOGIN_LOCKOUT_MAX_SECONDS: must be an integer of at least 1';
    case 'ADMIN_USERNAME':
      return 'ADMIN_USERNAME: must be 3-64 characters';
    case 'ADMIN_PASSWORD':
      return 'ADMIN_PASSWORD: must be 8-1024 characters';
    case 'CREDENTIAL_KEY':
      return 'CREDENTIAL_KEY: must be 64 hex characters (openssl rand -hex 32)';
    case 'TMDB_API_KEY':
      return 'TMDB_API_KEY: must be 1-256 characters';
    default:
      return 'invalid value — see docs/configuration.md';
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigValidationError(
      parsed.error.issues.map((issue) => fixHintFor(issue.path.join('.'))),
    );
  }
  const e = parsed.data;
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    logLevel: e.LOG_LEVEL,
    trustProxyHops: e.TRUST_PROXY_HOPS,
    loginRateLimitMax: e.LOGIN_RATE_LIMIT_MAX,
    loginRateLimitWindowSeconds: e.LOGIN_RATE_LIMIT_WINDOW_SECONDS,
    loginLockoutBaseSeconds: e.LOGIN_LOCKOUT_BASE_SECONDS,
    loginLockoutMaxSeconds: e.LOGIN_LOCKOUT_MAX_SECONDS,
    adminUsername: e.ADMIN_USERNAME,
    adminPassword: e.ADMIN_PASSWORD,
    credentialKey: e.CREDENTIAL_KEY,
    tmdbApiKey: e.TMDB_API_KEY,
  };
}