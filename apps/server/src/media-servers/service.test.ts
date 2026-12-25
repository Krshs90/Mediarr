import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import type { MediaServerRequest } from '@mediarr/shared';
import type { MediaServerRow, MediaServerStore } from './store.js';
import { createMediaServerService, MediaServerError, normalizeServerUrl } from './service.js';
import type { HttpFetch } from './clients.js';

const KEY = randomBytes(32).toString('hex');
const OTHER_KEY = randomBytes(32).toString('hex');

function fakeStore(seed: MediaServerRow[] = []): MediaServerStore & { rows: MediaServerRow[] } {
  const rows = [...seed];
  let nextId = seed.length + 1;
  return {
    rows,
    async list() {
      return rows;
    },
    async getById(id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async insert(row) {
      const created: MediaServerRow = {
        id: `id-${nextId++}`,
        createdAt: new Date(),
        health: null,
        ...row,
      };
      rows.push(created);
      return created;
    },
    async update(id, patch) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return null;
      Object.assign(row, patch);
      return row;
    },
    async remove(id) {
      const index = rows.findIndex((row) => row.id === id);
      if (index < 0) return false;
      rows.splice(index, 1);
      return true;
    },
    async setHealth(id, health, probed) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return;
      if (
        probed !== undefined &&
        (row.type !== probed.type ||
          row.url !== probed.url ||
          row.credential !== probed.credential)
      ) {
        return;
      }
      row.health = health;
    },
  };
}

interface FakeResponseSpec {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

function fakeFetch(responses: Array<FakeResponseSpec | Error>) {
  const calls: Array<{ url: string; init?: { headers?: Record<string, string>; body?: string } }> = [];
  let index = 0;
  const fn: HttpFetch = async (url, init) => {
    calls.push({ url, init: init ? { headers: init.headers, body: init.body } : undefined });
    const spec = responses[index++];
    if (spec === undefined) throw new Error('fakeFetch: no response left');
    if (spec instanceof Error) throw spec;
    const headers = spec.headers ?? {};
    return {
      status: spec.status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      json: async () => spec.body,
      text: async () =>
        typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body ?? ''),
    };
  };
  return { fn, calls };
}

function plexRequest(overrides: Partial<MediaServerRequest> = {}): MediaServerRequest {
  return {
    name: 'Main Plex',
    type: 'plex',
    url: 'http://plex.local:32400',
    token: 'plex-token-abc',
    ...overrides,
  };
}

describe('normalizeServerUrl', () => {
  it('strips trailing slashes', () => {
    expect(normalizeServerUrl('http://plex.local:32400/')).toBe('http://plex.local:32400');
    expect(normalizeServerUrl('  http://jf.local:8096///  ')).toBe('http://jf.local:8096');
  });

  it('rejects non-http(s) protocols, userinfo, queries and fragments', () => {
    for (const bad of ['ftp://x.local', 'not a url', 'http://user:***@host.local', 'http://host.local/?x=1', 'http://host.local/#f']) {
      expect(() => normalizeServerUrl(bad)).toThrow(MediaServerError);
    }
  });
});

describe('createMediaServerService — credential handling', () => {
  it('stores the Plex credential encrypted, never plaintext', async () => {
    const store = fakeStore();
    const service = createMediaServerService({ store, credentialKey: KEY });
    const dto = await service.create(plexRequest());
    const row = store.rows[0]!;
    expect(row.credential).not.toContain('plex-token-abc');
    expect(row.credential).not.toContain(dto.url);
    expect(decryptSecret(KEY, row.credential ?? '')).toBe('plex-token-abc');
    expect(dto).not.toHaveProperty('credential');
  });

  it('refuses credential operations without CREDENTIAL_KEY', async () => {
    const service = createMediaServerService({ store: fakeStore() });
    await expect(service.create(plexRequest())).rejects.toMatchObject({
      status: 503,
      code: 'credential_key_required',
    });
  });

  it('requires a token for Plex', async () => {
    const service = createMediaServerService({
      store: fakeStore(),
      credentialKey: KEY,
    });
    await expect(service.create(plexRequest({ token: undefined }))).rejects.toMatchObject({
      status: 400,
      code: 'credential_required',
    });
  });

  it('requires a token or username+password for Jellyfin', async () => {
    const service = createMediaServerService({ store: fakeStore(), credentialKey: KEY });
    const jellyfin = { name: 'JF', type: 'jellyfin' as const, url: 'http://jf.local:8096' };
    await expect(service.create({ ...jellyfin })).rejects.toMatchObject({
      status: 400,
      code: 'credential_required',
    });
    await expect(
      service.create({ ...jellyfin, username: 'bob' }),
    ).rejects.toMatchObject({ status: 400, code: 'credential_required' });
  });

  it('exchanges Jellyfin username/password and stores only the token', async () => {
    const store = fakeStore();
    const { fn, calls } = fakeFetch([
      { status: 200, body: { AccessToken: 'exchanged-token', User: { Name: 'bob' } } },
    ]);
    const service = createMediaServerService({ store, credentialKey: KEY, fetchImpl: fn });
    await service.create({
      name: 'JF',
      type: 'jellyfin',
      url: 'http://jf.local:8096',
      username: 'bob',
      password: 'hunter2',
    });
    expect(calls[0]?.url).toBe('http://jf.local:8096/Users/AuthenticateByName');
    const row = store.rows[0]!;
    expect(decryptSecret(KEY, row.credential ?? '')).toBe('exchanged-token');
    expect(row.credential).not.toContain('hunter2');
  });

  it('maps rejected Jellyfin credentials to 400 invalid_credentials', async () => {
    const { fn } = fakeFetch([{ status: 401 }]);
    const service = createMediaServerService({
      store: fakeStore(),
      credentialKey: KEY,
      fetchImpl: fn,
    });
    await expect(
      service.create({
        name: 'JF',
        type: 'jellyfin',
        url: 'http://jf.local:8096',
        username: 'bob',
        password: '***',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_credentials' });
  });

  it('maps an unreachable Jellyfin during exchange to 502', async () => {
    const { fn } = fakeFetch([new TypeError('fetch failed')]);
    const service = createMediaServerService({
      store: fakeStore(),
      credentialKey: KEY,
      fetchImpl: fn,
    });
    await expect(
      service.create({
        name: 'JF',
        type: 'jellyfin',
        url: 'http://jf.local:8096',
        username: 'bob',
        password: '***',
      }),
    ).rejects.toMatchObject({ status: 502, code: 'credential_exchange_failed' });
  });
});

describe('createMediaServerService — update', () => {
  it('keeps the stored credential when no credential fields are sent', async () => {
    const store = fakeStore();
    const service = createMediaServerService({ store, credentialKey: KEY });
    await service.create(plexRequest());
    const before = store.rows[0]!.credential;
    await service.update('id-1', { ...plexRequest(), name: 'Renamed', token: undefined });
    expect(store.rows[0]!.name).toBe('Renamed');
    expect(store.rows[0]!.credential).toBe(before);
  });

  it('replaces the credential when new fields are sent', async () => {
    const store = fakeStore();
    const service = createMediaServerService({ store, credentialKey: KEY });
    await service.create(plexRequest());
    await service.update('id-1', plexRequest({ token: 'rotated-token' }));
    expect(decryptSecret(KEY, store.rows[0]!.credential ?? '')).toBe('rotated-token');
  });

  it('requires a new credential when the type changes', async () => {
    const store = fakeStore();
    const service = createMediaServerService({ store, credentialKey: KEY });
    await service.create(plexRequest());
    await expect(
      service.update('id-1', {
        name: 'Main Plex',
        type: 'jellyfin',
        url: 'http://jf.local:8096',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'credential_required' });
    expect(store.rows[0]!.type).toBe('plex');
  });

  it('404s on an unknown id', async () => {
    const service = createMediaServerService({ store: fakeStore(), credentialKey: KEY });
    await expect(service.update('nope', plexRequest())).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    });
  });
});

describe('createMediaServerService — connectivity test', () => {
  it('probes with the decrypted stored credential', async () => {
    const store = fakeStore();
    const { fn, calls } = fakeFetch([{ status: 200, headers: { 'x-plex-version': '1.41.0' } }]);
    const service = createMediaServerService({ store, credentialKey: KEY, fetchImpl: fn });
    await service.create(plexRequest());
    const result = await service.test('id-1');
    expect(result).toEqual({ ok: true, version: '1.41.0' });
    expect(calls[0]?.init?.headers?.['X-Plex-Token']).toBe('plex-token-abc');
  });

  it('returns ok:false with a static message when the probe fails', async () => {
    const store = fakeStore();
    const { fn } = fakeFetch([{ status: 401 }]);
    const service = createMediaServerService({ store, credentialKey: KEY, fetchImpl: fn });
    await service.create(plexRequest());
    expect(await service.test('id-1')).toEqual({ ok: false, message: 'unauthorized' });
  });

  it('refuses to test a row without a credential', async () => {
    const store = fakeStore([
      {
        id: 'id-1',
        name: 'Broken',
        type: 'plex',
        url: 'http://plex.local:32400',
        credential: null,
        createdAt: new Date(),
        health: null,
      },
    ]);
    const service = createMediaServerService({ store, credentialKey: KEY });
    await expect(service.test('id-1')).rejects.toMatchObject({
      status: 400,
      code: 'credential_required',
    });
  });

  it('fails loudly on a tampered credential', async () => {
    const store = fakeStore([
      {
        id: 'id-1',
        name: 'Tampered',
        type: 'plex',
        url: 'http://plex.local:32400',
        credential: encryptSecret(OTHER_KEY, 'token'),
        createdAt: new Date(),
        health: null,
      },
    ]);
    const service = createMediaServerService({ store, credentialKey: KEY });
    await expect(service.test('id-1')).rejects.toThrow();
  });

  it('404s on an unknown id', async () => {
    const service = createMediaServerService({ store: fakeStore(), credentialKey: KEY });
    await expect(service.test('nope')).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    });
  });

  it('testRequest probes an unsaved configuration without storing it', async () => {
    const store = fakeStore();
    const { fn, calls } = fakeFetch([{ status: 200, headers: { 'x-plex-version': '1.41.0' } }]);
    const service = createMediaServerService({ store, credentialKey: KEY, fetchImpl: fn });
    const result = await service.testRequest(plexRequest());
    expect(result).toEqual({ ok: true, version: '1.41.0' });
    expect(store.rows).toHaveLength(0);
    expect(calls[0]?.init?.headers?.['X-Plex-Token']).toBe('plex-token-abc');
  });
});

describe('createMediaServerService — remove and list', () => {
  it('removes a server and 404s on a second remove', async () => {
    const store = fakeStore();
    const service = createMediaServerService({ store, credentialKey: KEY });
    await service.create(plexRequest());
    await service.remove('id-1');
    expect(store.rows).toHaveLength(0);
    await expect(service.remove('id-1')).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    });
  });

  it('lists DTOs without credentials', async () => {
    const store = fakeStore();
    const service = createMediaServerService({ store, credentialKey: KEY });
    await service.create(plexRequest());
    const [dto] = await service.list();
    expect(dto).toEqual({
      id: 'id-1',
      name: 'Main Plex',
      type: 'plex',
      url: 'http://plex.local:32400',
      createdAt: store.rows[0]!.createdAt.toISOString(),
      health: null,
    });
  });
});

describe('createMediaServerService — health persistence', () => {
  it('persists a successful test outcome with a checkedAt stamp', async () => {
    const store = fakeStore();
    const { fn } = fakeFetch([{ status: 200, headers: { 'x-plex-version': '1.41.0' } }]);
    const service = createMediaServerService({ store, credentialKey: KEY, fetchImpl: fn });
    await service.create(plexRequest());
    await service.test('id-1');
    expect(store.rows[0]!.health).toMatchObject({
      ok: true,
      version: '1.41.0',
      checkedAt: expect.any(String),
    });
  });

  it('persists failed outcomes too', async () => {
    const store = fakeStore();
    const { fn } = fakeFetch([{ status: 401 }]);
    const service = createMediaServerService({ store, credentialKey: KEY, fetchImpl: fn });
    await service.create(plexRequest());
    await service.test('id-1');
    expect(store.rows[0]!.health).toMatchObject({ ok: false, message: 'unauthorized' });
  });

  it('drops the outcome of a probe that an edit overtook', async () => {
    const store = fakeStore();
    let failProbe: (error: Error) => void = () => {};
    const fetchImpl: HttpFetch = () =>
      new Promise((_resolve, reject) => {
        failProbe = reject;
      });
    const service = createMediaServerService({ store, credentialKey: KEY, fetchImpl });
    await service.create(plexRequest());

    const probe = service.test('id-1');
    await vi.waitFor(() => expect(failProbe.length).toBe(1));
    await service.update('id-1', plexRequest({ url: 'http://fixed.local:32400' }));
    failProbe(new Error('connect ECONNREFUSED'));

    expect(await probe).toMatchObject({ ok: false });
    expect(store.rows[0]!.health).toBeNull();
  });

  it('clears health when the server configuration changes', async () => {
    const store = fakeStore();
    const { fn } = fakeFetch([{ status: 200, headers: { 'x-plex-version': '1.41.0' } }]);
    const service = createMediaServerService({ store, credentialKey: KEY, fetchImpl: fn });
    await service.create(plexRequest());
    await service.test('id-1');
    expect(store.rows[0]!.health).not.toBeNull();
    await service.update('id-1', plexRequest({ token: 'rotated' }));
    expect(store.rows[0]!.health).toBeNull();
  });

  it('does not persist health for unsaved testRequest configurations', async () => {
    const store = fakeStore();
    const { fn } = fakeFetch([{ status: 200 }]);
    const service = createMediaServerService({ store, credentialKey: KEY, fetchImpl: fn });
    await service.create(plexRequest());
    await service.testRequest(plexRequest());
    expect(store.rows[0]!.health).toBeNull();
  });

  it('maps stored health into list DTOs, dropping malformed jsonb', async () => {
    const store = fakeStore([
      {
        id: 'id-1',
        name: 'Good',
        type: 'plex',
        url: 'http://plex.local:32400',
        credential: null,
        createdAt: new Date(),
        health: { ok: true, version: '1.41.0', checkedAt: '2026-12-08T00:00:00.000Z' },
      },
      {
        id: 'id-2',
        name: 'Garbage',
        type: 'plex',
        url: 'http://plex.local:32401',
        credential: null,
        createdAt: new Date(),
        health: { nope: true },
      },
    ]);
    const service = createMediaServerService({ store, credentialKey: KEY });
    const dtos = await service.list();
    expect(dtos[0]?.health).toEqual({ ok: true, version: '1.41.0', checkedAt: '2026-12-08T00:00:00.000Z' });
    expect(dtos[1]?.health).toBeNull();
  });
});