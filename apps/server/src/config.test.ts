import { describe, expect, it } from 'vitest';
import { ConfigValidationError, loadConfig } from './config.js';

describe('loadConfig', () => {
  it('applies sane defaults for an empty environment', () => {
    const config = loadConfig({});
    expect(config).toMatchObject({
      nodeEnv: 'development',
      port: 3001,
      databaseUrl: 'postgres://mediarr:mediarr@localhost:5432/mediarr',
      redisUrl: 'redis://localhost:6379',
      logLevel: 'info',
      trustProxyHops: 1,
      loginRateLimitMax: 10,
      loginRateLimitWindowSeconds: 900,
      loginLockoutBaseSeconds: 60,
      loginLockoutMaxSeconds: 3600,
    });
    expect(config.adminUsername).toBeUndefined();
    expect(config.credentialKey).toBeUndefined();
    expect(config.tmdbApiKey).toBeUndefined();
  });

  it('reads and coerces values', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      PORT: '8080',
      DATABASE_URL: 'postgres://user:pass@db:5432/mediarr',
      REDIS_URL: 'redis://cache:6379/1',
      LOG_LEVEL: 'debug',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'correct-horse-battery',
      CREDENTIAL_KEY: 'a'.repeat(64),
      TMDB_API_KEY: '  tmdb-key-123  ',
    });
    expect(config.port).toBe(8080);
    expect(config.nodeEnv).toBe('production');
    expect(config.credentialKey).toBe('a'.repeat(64));
    expect(config.tmdbApiKey).toBe('tmdb-key-123');
  });

  it('treats an empty TMDB_API_KEY as unset (compose always exports it)', () => {
    expect(loadConfig({ TMDB_API_KEY: '' }).tmdbApiKey).toBeUndefined();
    expect(loadConfig({ TMDB_API_KEY: '   ' }).tmdbApiKey).toBeUndefined();
  });

  it('throws with a readable message on invalid values', () => {
    expect(() => loadConfig({ PORT: 'not-a-number' })).toThrow(/Invalid environment configuration/);
    expect(() => loadConfig({ NODE_ENV: 'staging' })).toThrow(/Invalid environment configuration/);
    expect(() => loadConfig({ CREDENTIAL_KEY: 'deadbeef' })).toThrow(/Invalid environment configuration/);
    expect(() => loadConfig({ ADMIN_PASSWORD: 'short' })).toThrow(/Invalid environment configuration/);
    expect(() => loadConfig({ LOGIN_LOCKOUT_BASE_SECONDS: '0' })).toThrow(/Invalid environment configuration/);
  });

  it('reads the lockout knobs', () => {
    const config = loadConfig({
      LOGIN_LOCKOUT_BASE_SECONDS: '30',
      LOGIN_LOCKOUT_MAX_SECONDS: '600',
    });
    expect(config.loginLockoutBaseSeconds).toBe(30);
    expect(config.loginLockoutMaxSeconds).toBe(600);
  });

  it('reads the trusted proxy count and rejects values that would trust none', () => {
    expect(loadConfig({ TRUST_PROXY_HOPS: '2' }).trustProxyHops).toBe(2);
    for (const value of ['0', '-1', '1.5', 'true', '']) {
      expect(configProblems({ TRUST_PROXY_HOPS: value })).toEqual([
        'TRUST_PROXY_HOPS: must be an integer of at least 1',
      ]);
    }
  });

  it('requires PORT within range when set', () => {
    expect(() => loadConfig({ PORT: '0' })).toThrow(/Invalid environment configuration/);
    expect(() => loadConfig({ PORT: '70000' })).toThrow(/Invalid environment configuration/);
  });
});

function configProblems(env: NodeJS.ProcessEnv): string[] {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigValidationError) return error.problems;
    throw error;
  }
  throw new Error('expected loadConfig to throw');
}

describe('config validation problems (#288)', () => {
  it('names the variable and the fix for an invalid CREDENTIAL_KEY', () => {
    const problems = configProblems({ CREDENTIAL_KEY: 'deadbeef' });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('CREDENTIAL_KEY');
    expect(problems[0]).toContain('openssl rand -hex 32');
  });

  it('reports one line per invalid variable', () => {
    const problems = configProblems({
      PORT: 'not-a-number',
      NODE_ENV: 'staging',
      ADMIN_PASSWORD: 'short',
    });
    expect(problems).toHaveLength(3);
    expect(problems.some((line) => line.startsWith('PORT:'))).toBe(true);
    expect(problems.some((line) => line.startsWith('NODE_ENV:'))).toBe(true);
    expect(problems.some((line) => line.startsWith('ADMIN_PASSWORD:'))).toBe(true);
  });

  it('never prints the invalid values themselves', () => {
    const problems = configProblems({
      NODE_ENV: 'leakenv1',
      LOG_LEVEL: 'leaklog2',
      PORT: 'leakport3',
      CREDENTIAL_KEY: 'leakkey4',
      ADMIN_PASSWORD: 'leakpw5',
      LOGIN_RATE_LIMIT_MAX: 'leakmax6',
    });
    expect(problems.length).toBeGreaterThanOrEqual(5);
    const joined = problems.join('\n');
    for (const token of [
      'leakenv1',
      'leaklog2',
      'leakport3',
      'leakkey4',
      'leakpw5',
      'leakmax6',
    ]) {
      expect(joined).not.toContain(token);
    }
  });
});