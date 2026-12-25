import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { loginErrorMessage } from './auth';

describe('loginErrorMessage (issue #296)', () => {
  it('explains invalid credentials on 401', () => {
    expect(loginErrorMessage(new ApiError(401, null))).toBe('Invalid username or password.');
  });

  it('includes the wait time on 429 when Retry-After is known', () => {
    expect(loginErrorMessage(new ApiError(429, null, 45))).toBe(
      'Too many failed attempts. Try again in 45 seconds.',
    );
    expect(loginErrorMessage(new ApiError(429, null, 120))).toBe(
      'Too many failed attempts. Try again in 2 minutes.',
    );
    expect(loginErrorMessage(new ApiError(429, null))).toBe(
      'Too many failed attempts. Please wait before trying again.',
    );
  });

  it('keeps the reachability hint for network or unexpected failures', () => {
    expect(loginErrorMessage(new Error('network'))).toBe('Sign-in failed. Is the server reachable?');
    expect(loginErrorMessage(new ApiError(500, null))).toBe(
      'Sign-in failed. Is the server reachable?',
    );
  });
});
