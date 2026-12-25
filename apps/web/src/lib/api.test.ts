import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, onUnauthorized } from './api';
import type { UserDto } from '@mediarr/shared';

const USER: UserDto = {
  id: 'u1',
  username: 'admin',
  role: 'admin',
  createdAt: '2026-12-09T00:00:00.000Z',
};

interface FakeResponseSpec {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

interface FakeCall {
  path: string;
  init?: RequestInit;
}

function stubFetch(responses: Array<FakeResponseSpec | Error>) {
  const calls: FakeCall[] = [];
  let index = 0;
  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    calls.push({ path, init });
    const spec = responses[index++];
    if (spec === undefined) throw new Error('stubFetch: no response left');
    if (spec instanceof Error) throw spec;
    const status = spec.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(spec.headers),
      json: async () => {
        // Mirror a real response with a non-JSON body: json() rejects.
        if (spec.body === undefined && status >= 400) throw new SyntaxError('Unexpected token');
        return spec.body;
      },
    };
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api request wrapper', () => {
  it('resolves the parsed JSON body on success', async () => {
    stubFetch([{ status: 200, body: { user: USER } }]);
    await expect(api.me()).resolves.toEqual({ user: USER });
  });

  it('throws ApiError with status and parsed body on non-2xx', async () => {
    stubFetch([{ status: 401, body: { error: 'invalid_credentials' } }]);
    const err = await api.me().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(401);
    expect((err as ApiError).body).toEqual({ error: 'invalid_credentials' });
  });

  it('tolerates a non-JSON error body', async () => {
    stubFetch([{ status: 502, body: undefined }]);
    const err = await api.me().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(502);
    expect((err as ApiError).body).toBeNull();
  });

  it('returns undefined for 204 responses', async () => {
    stubFetch([{ status: 204, body: undefined }]);
    await expect(api.logout()).resolves.toBeUndefined();
  });

  it('sends credentials, JSON content type, and a serialized body', async () => {
    const { calls } = stubFetch([{ status: 200, body: { user: USER } }]);
    await api.login({ username: 'admin', password: 'hunter2-long' });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.path).toBe('/api/v1/auth/login');
    expect(call?.init?.method).toBe('POST');
    expect(call?.init?.credentials).toBe('include');
    expect(call?.init?.body).toBe(JSON.stringify({ username: 'admin', password: 'hunter2-long' }));
    const headers = call?.init?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('propagates network errors', async () => {
    stubFetch([new Error('network down')]);
    await expect(api.health()).rejects.toThrow('network down');
  });
});

describe('onUnauthorized', () => {
  async function notifiedBy(call: () => Promise<unknown>, response: FakeResponseSpec) {
    stubFetch([response]);
    const listener = vi.fn();
    const unsubscribe = onUnauthorized(listener);
    await expect(call()).rejects.toBeInstanceOf(ApiError);
    unsubscribe();
    return listener.mock.calls.length;
  }

  const NO_SESSION = { status: 401, body: { error: 'unauthenticated' } };
  const WRONG_PASSWORD = { status: 401, body: { error: 'invalid_credentials' } };

  it('fires when a call is refused for lack of a session', async () => {
    expect(await notifiedBy(() => api.modules(), NO_SESSION)).toBe(1);
  });

  it('stays quiet when the 401 means a wrong password', async () => {
    const change = { currentPassword: 'typo-typo', newPassword: 'hunter3-long' };
    expect(await notifiedBy(() => api.changePassword(change), WRONG_PASSWORD)).toBe(0);
    const login = { username: 'admin', password: 'typo-typo' };
    expect(await notifiedBy(() => api.login(login), WRONG_PASSWORD)).toBe(0);
  });

  it('stays quiet for the session check itself and for other failures', async () => {
    expect(await notifiedBy(() => api.me(), NO_SESSION)).toBe(0);
    expect(await notifiedBy(() => api.modules(), { status: 403, body: { error: 'forbidden' } })).toBe(0);
    expect(await notifiedBy(() => api.modules(), { status: 401 })).toBe(0);
  });

  it('stops after unsubscribing', async () => {
    stubFetch([NO_SESSION]);
    const listener = vi.fn();
    onUnauthorized(listener)();
    await expect(api.modules()).rejects.toBeInstanceOf(ApiError);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('Retry-After', () => {
  async function retryAfter(headers?: Record<string, string>) {
    stubFetch([{ status: 429, body: { error: 'rate_limited' }, headers }]);
    const err = await api.login({ username: 'admin', password: 'x' }).catch((e: unknown) => e);
    return (err as ApiError).retryAfterSeconds;
  }

  it('reads delta-seconds', async () => {
    expect(await retryAfter({ 'Retry-After': '45' })).toBe(45);
  });

  it('reads an HTTP date as the seconds left', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-25T10:00:00Z'), toFake: ['Date'] });
    try {
      expect(await retryAfter({ 'Retry-After': 'Fri, 25 Dec 2026 10:02:00 GMT' })).toBe(120);
      expect(await retryAfter({ 'Retry-After': 'Fri, 25 Dec 2026 09:00:00 GMT' })).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['0', 'soon', ''])('ignores an unusable value (%j)', async (value) => {
    expect(await retryAfter({ 'Retry-After': value })).toBeUndefined();
  });

  it('is absent without the header', async () => {
    expect(await retryAfter()).toBeUndefined();
  });
});
