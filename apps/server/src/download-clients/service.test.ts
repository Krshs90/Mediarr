import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import type { FetchResponse, HttpFetch } from '../media-servers/clients.js';
import {
  createDownloadClientService,
  DownloadClientError,
  normalizeClientUrl,
  normalizeRemotePathMappings,
  validateTorrentLink,
} from './service.js';
import type { DownloadClientRow, DownloadClientStore } from './store.js';
import type { DownloadAcquisitionDefaults } from '@mediarr/shared';
import {
  DOWNLOAD_DEFAULT_CLIENT_KEY_PREFIX,
  categoryKey,
  defaultCategoryFor,
  defaultClientKey,
  type DownloadDefaultsStore,
} from './settings.js';

const TEST_KEY = '1111111111111111111111111111111111111111111111111111111111111111';
const SECRET = '***';
const HASH = '0123456789abcdef0123456789abcdef01234567';

const BASE_REQUEST = {
  name: 'Home Transmission',
  type: 'transmission' as const,
  url: 'http://transmission.example.org:9091',
};

function createFakeStore(initial: DownloadClientRow[] = []): DownloadClientStore & { rows: DownloadClientRow[] } {
  const rows = [...initial];
  return {
    rows,
    async list() {
      return [...rows];
    },
    async getById(id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async insert(row) {
      const created: DownloadClientRow = {
        id: randomUUID(),
        name: row.name,
        type: row.type,
        url: row.url,
        username: row.username,
        password: row.password,
        createdAt: new Date('2026-12-18T00:00:00Z'),
        health: null,
        seedRatioLimit: row.seedRatioLimit,
        seedLimitMinutes: row.seedLimitMinutes,
        remotePathMappings: row.remotePathMappings,
      };
      rows.push(created);
      return { ...created };
    },
    async update(id, patch) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return null;
      if (patch.name !== undefined) row.name = patch.name;
      if (patch.type !== undefined) row.type = patch.type;
      if (patch.url !== undefined) row.url = patch.url;
      if (patch.username !== undefined) row.username = patch.username;
      if (patch.password !== undefined) row.password = patch.password;
      if (patch.seedRatioLimit !== undefined) row.seedRatioLimit = patch.seedRatioLimit;
      if (patch.seedLimitMinutes !== undefined) row.seedLimitMinutes = patch.seedLimitMinutes;
      if (patch.remotePathMappings !== undefined) row.remotePathMappings = patch.remotePathMappings;
      return { ...row };
    },
    async remove(id) {
      const index = rows.findIndex((row) => row.id === id);
      if (index === -1) return false;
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
          row.username !== probed.username ||
          row.password !== probed.password)
      ) {
        return;
      }
      row.health = health;
    },
  };
}

function seedRow(overrides: Partial<DownloadClientRow> = {}): DownloadClientRow {
  return {
    id: randomUUID(),
    name: 'Home Transmission',
    type: 'transmission',
    url: 'http://transmission.example.org:9091',
    username: null,
    password: null,
    createdAt: new Date('2026-12-18T00:00:00Z'),
    health: null,
    seedRatioLimit: null,
    seedLimitMinutes: null,
    remotePathMappings: [],
    ...overrides,
  };
}

/** In-memory stand-in for the settings-table acquisition-defaults store. */
function createFakeDefaultsStore(): DownloadDefaultsStore {
  const rows = new Map<string, string>();
  return {
    async getDefaults(): Promise<DownloadAcquisitionDefaults> {
      const defaultClients: DownloadAcquisitionDefaults['defaultClients'] = {
        tv: rows.get(defaultClientKey('tv')) ?? null,
        movies: rows.get(defaultClientKey('movies')) ?? null,
        music: rows.get(defaultClientKey('music')) ?? null,
        books: rows.get(defaultClientKey('books')) ?? null,
      };
      const categories: DownloadAcquisitionDefaults['categories'] = {
        tv: rows.get(categoryKey('tv')) ?? defaultCategoryFor('tv'),
        movies: rows.get(categoryKey('movies')) ?? defaultCategoryFor('movies'),
        music: rows.get(categoryKey('music')) ?? defaultCategoryFor('music'),
        books: rows.get(categoryKey('books')) ?? defaultCategoryFor('books'),
      };
      return { defaultClients, categories };
    },
    async setDefaultClient(moduleId, clientId) {
      const key = defaultClientKey(moduleId);
      if (clientId === null) {
        rows.delete(key);
      } else {
        rows.set(key, clientId);
      }
    },
    async setCategory(moduleId, category) {
      const key = categoryKey(moduleId);
      if (category === null) {
        rows.delete(key);
      } else {
        rows.set(key, category);
      }
    },
    async clearClientReferences(clientId) {
      for (const [key, value] of [...rows]) {
        if (key.startsWith(DOWNLOAD_DEFAULT_CLIENT_KEY_PREFIX) && value === clientId) {
          rows.delete(key);
        }
      }
    },
  };
}

function rpcOk(arguments_: Record<string, unknown> = {}): HttpFetch {
  return async () => ({
    status: 200,
    headers: { get: () => null },
    json: async () => ({ result: 'success', arguments: arguments_ }),
    text: async () => '{}',
  });
}

async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'no-error';
  } catch (error) {
    if (error instanceof DownloadClientError) {
      return `${error.status}:${error.code}`;
    }
    throw error;
  }
}

describe('normalizeClientUrl', () => {
  it('accepts plain http(s) origins and strips trailing slashes', () => {
    expect(normalizeClientUrl('http://host:9091')).toBe('http://host:9091');
    expect(normalizeClientUrl('https://host/transmission/')).toBe('https://host/transmission');
  });

  it('rejects non-http protocols, userinfo, queries and fragments', () => {
    for (const raw of ['not a url', 'ftp://host', 'http://user:pass@host', 'http://host?x=1', 'http://host#f']) {
      expect(() => normalizeClientUrl(raw)).toThrow(DownloadClientError);
    }
  });
});

describe('validateTorrentLink', () => {
  it('accepts magnet URIs and http(s) URLs with tracker queries', () => {
    expect(() => validateTorrentLink('magnet:?xt=urn:btih:abc&tr=http%3A%2F%2Ftracker')).not.toThrow();
    expect(() => validateTorrentLink('http://indexer.example.org/file.torrent?id=1')).not.toThrow();
  });

  it('rejects bare magnets, other schemes and userinfo', () => {
    for (const link of ['magnet:', 'ftp://host/f.torrent', 'file:///f.torrent', 'http://user@host/f.torrent', 'notaurl']) {
      expect(() => validateTorrentLink(link)).toThrow(DownloadClientError);
    }
  });

  it('rejects links carrying raw line breaks', () => {
    for (const link of [
      `magnet:?xt=urn:btih:${HASH}\r\ninjected: 1`,
      'http://host/a\r\nb.torrent',
    ]) {
      expect(() => validateTorrentLink(link)).toThrow(DownloadClientError);
    }
  });
});

describe('download-client CRUD', () => {
  it('creates without credentials when the pair is omitted', async () => {
    const store = createFakeStore();
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore() });
    const dto = await service.create(BASE_REQUEST);
    expect(dto).toMatchObject({ name: 'Home Transmission', type: 'transmission', username: null });
    expect('password' in dto).toBe(false);
    expect(store.rows[0]!.password).toBeNull();
  });

  it('encrypts the password and keeps the username plain on create', async () => {
    const store = createFakeStore();
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore() });
    const dto = await service.create({ ...BASE_REQUEST, username: 'mediarr', password: SECRET });
    expect(dto.username).toBe('mediarr');
    const stored = store.rows[0]!;
    expect(stored.username).toBe('mediarr');
    expect(stored.password).not.toContain(SECRET);
    expect(decryptSecret(TEST_KEY, stored.password as string)).toBe(SECRET);
  });

  it('refuses credential operations without a credential key', async () => {
    const store = createFakeStore();
    const service = createDownloadClientService({ store, defaultsStore: createFakeDefaultsStore() });
    expect(await errorCode(service.create({ ...BASE_REQUEST, username: 'u', password: 'p' }))).toBe(
      '503:credential_key_required',
    );
    // Without credentials no key is needed.
    await expect(service.create(BASE_REQUEST)).resolves.toBeDefined();
  });

  it('rejects a half credential pair', async () => {
    const service = createDownloadClientService({
      store: createFakeStore(),
      credentialKey: TEST_KEY,
      defaultsStore: createFakeDefaultsStore(),
    });
    expect(
      await errorCode(service.create({ ...BASE_REQUEST, username: 'u' })),
    ).toBe('400:credential_required');
    expect(
      await errorCode(service.create({ ...BASE_REQUEST, password: SECRET })),
    ).toBe('400:credential_required');
  });

  it('rejects malformed URLs on create', async () => {
    const service = createDownloadClientService({
      store: createFakeStore(),
      credentialKey: TEST_KEY,
      defaultsStore: createFakeDefaultsStore(),
    });
    expect(await errorCode(service.create({ ...BASE_REQUEST, url: 'ftp://host' }))).toBe(
      '400:invalid_request',
    );
  });

  it('updates: keeps the stored credential when the pair is omitted', async () => {
    const ciphertext = encryptSecret(TEST_KEY, SECRET);
    const store = createFakeStore([
      seedRow({ username: 'mediarr', password: ciphertext, health: { ok: true, checkedAt: 'x' } }),
    ]);
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore() });
    const dto = await service.update(store.rows[0]!.id, {
      ...BASE_REQUEST,
      name: 'Renamed',
    });
    expect(dto.name).toBe('Renamed');
    expect(store.rows[0]!.password).toBe(ciphertext);
    expect(store.rows[0]!.username).toBe('mediarr');
    // The stored outcome described the old configuration — it is dropped.
    expect(store.rows[0]!.health).toBeNull();
  });

  it('updates: requires the credential again when the URL changes (#295)', async () => {
    const ciphertext = encryptSecret(TEST_KEY, SECRET);
    const store = createFakeStore([seedRow({ username: 'mediarr', password: ciphertext })]);
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore() });
    const id = store.rows[0]!.id;
    const moved = { ...BASE_REQUEST, url: 'http://elsewhere.example.org:9091' };

    expect(await errorCode(service.update(id, moved))).toBe('400:credential_required');
    expect(store.rows[0]).toMatchObject({ url: BASE_REQUEST.url, password: ciphertext });

    // The same address spelled differently is not a change.
    await service.update(id, { ...BASE_REQUEST, url: `${BASE_REQUEST.url}/` });
    expect(store.rows[0]!.password).toBe(ciphertext);

    await service.update(id, { ...moved, username: 'mediarr', password: 'new' });
    expect(store.rows[0]!.url).toBe(moved.url);
    expect(decryptSecret(TEST_KEY, store.rows[0]!.password as string)).toBe('new');
  });

  it('updates: moves a client without credentials to a new URL freely', async () => {
    const store = createFakeStore([seedRow()]);
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore() });
    const url = 'http://elsewhere.example.org:9091';
    await service.update(store.rows[0]!.id, { ...BASE_REQUEST, url });
    expect(store.rows[0]!.url).toBe(url);
  });

  it('updates: replaces the credential when the pair is supplied', async () => {
    const store = createFakeStore([seedRow({ username: 'old', password: encryptSecret(TEST_KEY, 'old') })]);
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore() });
    await service.update(store.rows[0]!.id, { ...BASE_REQUEST, username: 'new', password: SECRET });
    expect(store.rows[0]!.username).toBe('new');
    expect(decryptSecret(TEST_KEY, store.rows[0]!.password as string)).toBe(SECRET);
  });

  it('updates: rejects a half pair and unknown ids', async () => {
    const store = createFakeStore([seedRow()]);
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore() });
    expect(
      await errorCode(service.update(store.rows[0]!.id, { ...BASE_REQUEST, username: 'only' })),
    ).toBe('400:credential_required');
    expect(await errorCode(service.update(randomUUID(), BASE_REQUEST))).toBe('404:not_found');
  });

  it('removes: 404 for unknown ids, success otherwise', async () => {
    const store = createFakeStore([seedRow()]);
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore() });
    await expect(service.remove(store.rows[0]!.id)).resolves.toBeUndefined();
    await expect(service.remove(randomUUID())).rejects.toThrow(DownloadClientError);
  });

  it('lists with health parsed from jsonb', async () => {
    const store = createFakeStore([
      seedRow({ health: { ok: true, version: '4.0.6', checkedAt: '2026-12-18T00:00:00Z' } }),
      seedRow({ health: { garbage: true } }),
    ]);
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore() });
    const [first, second] = await service.list();
    expect(first!.health).toEqual({ ok: true, version: '4.0.6', checkedAt: '2026-12-18T00:00:00Z' });
    // Malformed jsonb surfaces as null, never as raw data.
    expect(second!.health).toBeNull();
  });
});

describe('download-client connectivity tests', () => {
  it('probes a stored client, decrypting its password, and persists the outcome', async () => {
    const store = createFakeStore([
      seedRow({ username: 'mediarr', password: encryptSecret(TEST_KEY, SECRET) }),
    ]);
    let sawAuth: string | undefined;
    const fetchImpl: HttpFetch = async (_url, init) => {
      sawAuth = init?.headers?.Authorization;
      return {
        status: 200,
        headers: { get: () => null },
        json: async () => ({ result: 'success', arguments: { version: '4.0.6' } }),
        text: async () => '{}',
      } satisfies FetchResponse;
    };
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore(), fetchImpl });
    const result = await service.test(store.rows[0]!.id);
    expect(result).toEqual({ ok: true, version: '4.0.6' });
    expect(sawAuth).toBe(`Basic ${Buffer.from(`mediarr:${SECRET}`).toString('base64')}`);
    expect(store.rows[0]!.health).toMatchObject({ ok: true, version: '4.0.6' });
    expect(typeof (store.rows[0]!.health as { checkedAt: string }).checkedAt).toBe('string');
  });

  it('drops the outcome of a probe that an edit overtook', async () => {
    const store = createFakeStore([seedRow()]);
    const id = store.rows[0]!.id;
    let failProbe: (error: Error) => void = () => {};
    const fetchImpl: HttpFetch = () =>
      new Promise((_resolve, reject) => {
        failProbe = reject;
      });
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, fetchImpl, defaultsStore: createFakeDefaultsStore() });

    const probe = service.test(id);
    await vi.waitFor(() => expect(failProbe.length).toBe(1));
    await service.update(id, { ...BASE_REQUEST, url: 'http://fixed.example.org:9091' });
    failProbe(new Error('connect ECONNREFUSED'));

    expect(await probe).toMatchObject({ ok: false });
    expect(store.rows[0]!.health).toBeNull();
  });

  it('persists failures with a static reason code', async () => {
    const store = createFakeStore([seedRow()]);
    const fetchImpl: HttpFetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore(), fetchImpl });
    const result = await service.test(store.rows[0]!.id);
    expect(result).toEqual({ ok: false, message: 'unreachable' });
    expect(store.rows[0]!.health).toMatchObject({ ok: false, message: 'unreachable' });
  });

  it('404s a test for an unknown client', async () => {
    const service = createDownloadClientService({
      store: createFakeStore(),
      credentialKey: TEST_KEY,
      defaultsStore: createFakeDefaultsStore(),
    });
    expect(await errorCode(service.test(randomUUID()))).toBe('404:not_found');
  });

  it('testRequest probes an unsaved configuration without touching the store', async () => {
    const store = createFakeStore();
    const fetchImpl = rpcOk({ version: '4.0.6' });
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore(), fetchImpl });
    const result = await service.testRequest({ ...BASE_REQUEST, username: 'u', password: SECRET });
    expect(result).toEqual({ ok: true, version: '4.0.6' });
    expect(store.rows).toHaveLength(0);
  });
});

describe('download-client torrent operations', () => {
  it('lists torrents through the stored client', async () => {
    const store = createFakeStore([seedRow()]);
    const fetchImpl = rpcOk({
      torrents: [
        {
          hashString: HASH,
          name: 'Release',
          status: 4,
          percentDone: 0.4,
          labels: ['tv'],
          addedDate: 1765000000,
        },
      ],
    });
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore(), fetchImpl });
    const torrents = await service.listTorrents(store.rows[0]!.id);
    expect(torrents).toEqual([
      {
        id: HASH,
        name: 'Release',
        status: 'downloading',
        progress: 0.4,
        downloadPath: null,
        category: 'tv',
        addedAt: new Date(1765000000 * 1000).toISOString(),
        completedAt: null,
      },
    ]);
  });

  it('adds a torrent and passes category/path/paused through', async () => {
    const store = createFakeStore([seedRow()]);
    let body: Record<string, unknown> = {};
    const fetchImpl: HttpFetch = async (_url, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return {
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          result: 'success',
          arguments: { 'torrent-added': { id: 1, name: 'Release', hashString: HASH } },
        }),
        text: async () => '{}',
      } satisfies FetchResponse;
    };
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore(), fetchImpl });
    const result = await service.addTorrent(store.rows[0]!.id, {
      link: `magnet:?xt=urn:btih:${HASH}`,
      category: 'tv',
      path: '/downloads/tv',
      paused: true,
    });
    expect(result).toEqual({ id: HASH, name: 'Release', duplicate: false });
    const args = body.arguments as Record<string, unknown>;
    expect(args.labels).toEqual(['tv']);
    expect(args['download-dir']).toBe('/downloads/tv');
    expect(args.paused).toBe(true);
  });

  it('applies seed limits with a torrent-set follow-up in per-torrent mode (#29)', async () => {
    const store = createFakeStore([seedRow()]);
    const calls: Array<{ method: string; arguments: Record<string, unknown> }> = [];
    const fetchImpl: HttpFetch = async (_url, init) => {
      const envelope = JSON.parse(String(init?.body)) as {
        method: string;
        arguments: Record<string, unknown>;
      };
      calls.push(envelope);
      return {
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          result: 'success',
          arguments:
            envelope.method === 'torrent-add'
              ? { 'torrent-added': { id: 1, name: 'Release', hashString: HASH } }
              : {},
        }),
        text: async () => '{}',
      } satisfies FetchResponse;
    };
    const service = createDownloadClientService({
      store,
      credentialKey: TEST_KEY,
      defaultsStore: createFakeDefaultsStore(),
      fetchImpl,
    });
    const result = await service.addTorrent(store.rows[0]!.id, {
      link: `magnet:?xt=urn:btih:${HASH}`,
      seedRatioLimit: 2.5,
      seedLimitMinutes: 300,
    });
    expect(result).toEqual({ id: HASH, name: 'Release', duplicate: false });
    // torrent-add never carries the limits — the follow-up torrent-set
    // does, with mode 1 (the per-torrent override in both enums).
    expect(calls).toHaveLength(2);
    expect(calls[1]!.method).toBe('torrent-set');
    expect(calls[1]!.arguments).toEqual({
      ids: [HASH],
      seedRatioLimit: 2.5,
      seedRatioMode: 1,
      seedIdleLimit: 300,
      seedIdleMode: 1,
    });
  });

  it('sends no torrent-set follow-up without limits or on a duplicate add', async () => {
    const store = createFakeStore([seedRow()]);
    const methods: string[] = [];
    const fetchImpl: HttpFetch = async (_url, init) => {
      const envelope = JSON.parse(String(init?.body)) as { method: string };
      methods.push(envelope.method);
      return {
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          result: 'success',
          arguments: { 'torrent-duplicate': { id: 1, name: 'Release', hashString: HASH } },
        }),
        text: async () => '{}',
      } satisfies FetchResponse;
    };
    const service = createDownloadClientService({
      store,
      credentialKey: TEST_KEY,
      defaultsStore: createFakeDefaultsStore(),
      fetchImpl,
    });
    // A duplicate carries its own configuration: even with limits set, the
    // add is the only call.
    const duplicate = await service.addTorrent(store.rows[0]!.id, {
      link: `magnet:?xt=urn:btih:${HASH}`,
      seedRatioLimit: 2,
    });
    expect(duplicate.duplicate).toBe(true);
    expect(methods).toEqual(['torrent-add']);
    // No limits: no follow-up either.
    methods.length = 0;
    await service.addTorrent(store.rows[0]!.id, { link: `magnet:?xt=urn:btih:${HASH}` });
    expect(methods).toEqual(['torrent-add']);
  });

  it('keeps the add outcome when the limit follow-up fails (best-effort)', async () => {
    const store = createFakeStore([seedRow()]);
    let calls = 0;
    const fetchImpl: HttpFetch = async () => {
      calls += 1;
      return {
        status: 200,
        headers: { get: () => null },
        json: async () =>
          calls === 1
            ? { result: 'success', arguments: { 'torrent-added': { id: 1, name: 'Release', hashString: HASH } } }
            : { result: 'error' },
        text: async () => '{}',
      } satisfies FetchResponse;
    };
    const service = createDownloadClientService({
      store,
      credentialKey: TEST_KEY,
      defaultsStore: createFakeDefaultsStore(),
      fetchImpl,
    });
    // The torrent is downloading — a failed limit-set never fails the add.
    const result = await service.addTorrent(store.rows[0]!.id, {
      link: `magnet:?xt=urn:btih:${HASH}`,
      seedRatioLimit: 2,
    });
    expect(result).toEqual({ id: HASH, name: 'Release', duplicate: false });
    expect(calls).toBe(2);
  });

  it('rejects malformed links and torrent ids before any RPC', async () => {
    const store = createFakeStore([seedRow()]);
    const service = createDownloadClientService({
      store,
      credentialKey: TEST_KEY,
      defaultsStore: createFakeDefaultsStore(),
      fetchImpl: rpcOk(),
    });
    expect(
      await errorCode(service.addTorrent(store.rows[0]!.id, { link: 'ftp://host/f.torrent' })),
    ).toBe('400:invalid_request');
    expect(
      await errorCode(service.addTorrent(store.rows[0]!.id, { link: 'magnet:' })),
    ).toBe('400:invalid_request');
    expect(await errorCode(service.pauseTorrent(store.rows[0]!.id, 'not-a-hash'))).toBe(
      '400:invalid_request',
    );
    // A 39-character hash is one short; the shape check is exact.
    expect(
      await errorCode(service.resumeTorrent(store.rows[0]!.id, HASH.slice(0, 39))),
    ).toBe('400:invalid_request');
  });

  it('maps RPC failures to 502 with the static code', async () => {
    const store = createFakeStore([seedRow()]);
    const fetchImpl: HttpFetch = async () => ({
      status: 401,
      headers: { get: () => null },
      json: async () => ({}),
      text: async () => '',
    });
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore(), fetchImpl });
    expect(await errorCode(service.listTorrents(store.rows[0]!.id))).toBe('502:unauthorized');
    expect(
      await errorCode(service.removeTorrent(store.rows[0]!.id, HASH)),
    ).toBe('502:unauthorized');
  });

  it('404s torrent operations on an unknown client', async () => {
    const service = createDownloadClientService({
      store: createFakeStore(),
      credentialKey: TEST_KEY,
      defaultsStore: createFakeDefaultsStore(),
      fetchImpl: rpcOk(),
    });
    expect(await errorCode(service.listTorrents(randomUUID()))).toBe('404:not_found');
    expect(await errorCode(service.pauseTorrent(randomUUID(), HASH))).toBe('404:not_found');
  });

  it('needs the credential key to open a stored password for torrent ops', async () => {
    const store = createFakeStore([seedRow({ username: 'u', password: encryptSecret(TEST_KEY, SECRET) })]);
    const service = createDownloadClientService({
      store,
      defaultsStore: createFakeDefaultsStore(),
      fetchImpl: rpcOk(),
    });
    expect(await errorCode(service.listTorrents(store.rows[0]!.id))).toBe(
      '503:credential_key_required',
    );
  });

  it('pauses, resumes and removes with the right RPC methods', async () => {
    const store = createFakeStore([seedRow()]);
    const methods: string[] = [];
    const fetchImpl: HttpFetch = async (_url, init) => {
      methods.push(String((JSON.parse(String(init?.body)) as { method: string }).method));
      return {
        status: 200,
        headers: { get: () => null },
        json: async () => ({ result: 'success', arguments: {} }),
        text: async () => '{}',
      } satisfies FetchResponse;
    };
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore(), fetchImpl });
    await service.pauseTorrent(store.rows[0]!.id, HASH);
    await service.resumeTorrent(store.rows[0]!.id, HASH);
    await service.removeTorrent(store.rows[0]!.id, HASH);
    expect(methods).toEqual(['torrent-stop', 'torrent-start', 'torrent-remove']);
  });
});

describe('qBittorrent dispatch', () => {
  const QB_URL = 'http://qbittorrent.example.org:8080';

  it('probes a stored qBittorrent client through login + app/version', async () => {
    const store = createFakeStore([
      seedRow({
        type: 'qbittorrent',
        url: QB_URL,
        username: 'admin',
        password: encryptSecret(TEST_KEY, SECRET),
      }),
    ]);
    const urls: string[] = [];
    const fetchImpl: HttpFetch = async (url) => {
      urls.push(url);
      if (url.endsWith('/api/v2/auth/login')) {
        return {
          status: 200,
          headers: {
            get: (name) => (name.toLowerCase() === 'set-cookie' ? 'SID=abc123; Path=/' : null),
          },
          json: async () => undefined,
          text: async () => 'Ok.',
        } satisfies FetchResponse;
      }
      return {
        status: 200,
        headers: { get: () => null },
        json: async () => undefined,
        text: async () => 'v5.0.2',
      } satisfies FetchResponse;
    };
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore(), fetchImpl });
    const result = await service.test(store.rows[0]!.id);
    expect(result).toEqual({ ok: true, version: 'v5.0.2' });
    expect(urls).toEqual([`${QB_URL}/api/v2/auth/login`, `${QB_URL}/api/v2/app/version`]);
    expect(store.rows[0]!.health).toMatchObject({ ok: true, version: 'v5.0.2' });
  });

  it('tests an unsaved qBittorrent configuration without touching the store', async () => {
    const store = createFakeStore();
    const fetchImpl: HttpFetch = async () => ({
      status: 200,
      headers: { get: () => null },
      json: async () => undefined,
      text: async () => 'v5.0.2',
    } satisfies FetchResponse);
    const service = createDownloadClientService({ store, credentialKey: TEST_KEY, defaultsStore: createFakeDefaultsStore(), fetchImpl });
    const result = await service.testRequest({
      name: 'Home qBittorrent',
      type: 'qbittorrent',
      url: QB_URL,
    });
    expect(result).toEqual({ ok: true, version: 'v5.0.2' });
    expect(store.rows).toHaveLength(0);
  });

  it('rejects add-torrent fields carrying raw line breaks', async () => {
    const store = createFakeStore([seedRow()]);
    const service = createDownloadClientService({
      store,
      credentialKey: TEST_KEY,
      defaultsStore: createFakeDefaultsStore(),
      fetchImpl: rpcOk(),
    });
    expect(
      await errorCode(
        service.addTorrent(store.rows[0]!.id, {
          link: `magnet:?xt=urn:btih:${HASH}`,
          category: 'tv\ninjected',
        }),
      ),
    ).toBe('400:invalid_request');
    expect(
      await errorCode(
        service.addTorrent(store.rows[0]!.id, {
          link: `magnet:?xt=urn:btih:${HASH}`,
          path: '/downloads\r\ninjected',
        }),
      ),
    ).toBe('400:invalid_request');
  });
});

describe('download-client seed limits (#33)', () => {
  it('stores seed limits on create and surfaces them on the DTO', async () => {
    const store = createFakeStore();
    const service = createDownloadClientService({
      store,
      credentialKey: TEST_KEY,
      defaultsStore: createFakeDefaultsStore(),
    });
    const dto = await service.create({ ...BASE_REQUEST, seedRatioLimit: 2, seedLimitMinutes: 300 });
    expect(dto.seedRatioLimit).toBe(2);
    expect(dto.seedLimitMinutes).toBe(300);
  });

  it('defaults to no limits when the fields are omitted', async () => {
    const store = createFakeStore();
    const service = createDownloadClientService({
      store,
      credentialKey: TEST_KEY,
      defaultsStore: createFakeDefaultsStore(),
    });
    const dto = await service.create(BASE_REQUEST);
    expect(dto.seedRatioLimit).toBeNull();
    expect(dto.seedLimitMinutes).toBeNull();
  });

  it('update: an omitted limit keeps the stored value, null clears it', async () => {
    const store = createFakeStore([seedRow({ seedRatioLimit: 2, seedLimitMinutes: 300 })]);
    const service = createDownloadClientService({
      store,
      credentialKey: TEST_KEY,
      defaultsStore: createFakeDefaultsStore(),
    });
    const kept = await service.update(store.rows[0]!.id, { ...BASE_REQUEST, name: 'Renamed' });
    expect(kept.seedRatioLimit).toBe(2);
    expect(kept.seedLimitMinutes).toBe(300);
    const cleared = await service.update(store.rows[0]!.id, {
      ...BASE_REQUEST,
      seedRatioLimit: null,
      seedLimitMinutes: null,
    });
    expect(cleared.seedRatioLimit).toBeNull();
    expect(cleared.seedLimitMinutes).toBeNull();
  });
});

describe('remote path mappings (#336)', () => {
  function serviceFor(store: ReturnType<typeof createFakeStore>) {
    return createDownloadClientService({
      store,
      credentialKey: TEST_KEY,
      defaultsStore: createFakeDefaultsStore(),
    });
  }

  it('stores mappings on create and surfaces them normalized on the DTO', async () => {
    const store = createFakeStore();
    const dto = await serviceFor(store).create({
      ...BASE_REQUEST,
      remotePathMappings: [{ clientPath: ' /downloads/ ', serverPath: '/data/torrents//' }],
    });
    expect(dto.remotePathMappings).toEqual([
      { clientPath: '/downloads', serverPath: '/data/torrents' },
    ]);
  });

  it('defaults to no mappings when the field is omitted', async () => {
    const store = createFakeStore();
    const dto = await serviceFor(store).create(BASE_REQUEST);
    expect(dto.remotePathMappings).toEqual([]);
  });

  it('update: an omitted list keeps the stored one, an array replaces or clears it', async () => {
    const store = createFakeStore([
      seedRow({ remotePathMappings: [{ clientPath: '/dl', serverPath: '/data/dl' }] }),
    ]);
    const service = serviceFor(store);
    const kept = await service.update(store.rows[0]!.id, { ...BASE_REQUEST, name: 'Renamed' });
    expect(kept.remotePathMappings).toEqual([{ clientPath: '/dl', serverPath: '/data/dl' }]);
    const replaced = await service.update(store.rows[0]!.id, {
      ...BASE_REQUEST,
      remotePathMappings: [{ clientPath: '/other', serverPath: '/srv' }],
    });
    expect(replaced.remotePathMappings).toEqual([{ clientPath: '/other', serverPath: '/srv' }]);
    const cleared = await service.update(store.rows[0]!.id, {
      ...BASE_REQUEST,
      remotePathMappings: [],
    });
    expect(cleared.remotePathMappings).toEqual([]);
  });

  it('reads a malformed stored list as no mappings', async () => {
    const store = createFakeStore([seedRow({ remotePathMappings: { nope: true } })]);
    const list = await serviceFor(store).list();
    expect(list[0]?.remotePathMappings).toEqual([]);
  });

  it('rejects malformed mappings with the static invalid_request code', async () => {
    const store = createFakeStore();
    const service = serviceFor(store);
    const cases = [
      { clientPath: 'downloads', serverPath: '/data' },
      { clientPath: '/dl', serverPath: 'data' },
      { clientPath: '/', serverPath: '/data' },
      { clientPath: '/dl\n', serverPath: '/data' },
      { clientPath: '/dl', serverPath: '/data\r\n' },
    ];
    for (const mapping of cases) {
      expect(
        await errorCode(service.create({ ...BASE_REQUEST, remotePathMappings: [mapping] })),
      ).toBe('400:invalid_request');
    }
    // '/dl' and '/dl/' normalize to the same prefix — ambiguous, refused.
    expect(
      await errorCode(
        service.create({
          ...BASE_REQUEST,
          remotePathMappings: [
            { clientPath: '/dl', serverPath: '/data' },
            { clientPath: '/dl/', serverPath: '/other' },
          ],
        }),
      ),
    ).toBe('400:invalid_request');
  });

  it('accepts the server root as a target, but not as a client path', () => {
    expect(normalizeRemotePathMappings([{ clientPath: '/mnt/user/', serverPath: '/' }])).toEqual([
      { clientPath: '/mnt/user', serverPath: '/' },
    ]);
    expect(() =>
      normalizeRemotePathMappings([{ clientPath: '//', serverPath: '/data' }]),
    ).toThrow('invalid_request');
  });

  it('normalizeRemotePathMappings trims, strips separators and keeps order', () => {
    expect(
      normalizeRemotePathMappings([
        { clientPath: ' /a ', serverPath: ' /b ' },
        { clientPath: '/a/deep', serverPath: '/c' },
      ]),
    ).toEqual([
      { clientPath: '/a', serverPath: '/b' },
      { clientPath: '/a/deep', serverPath: '/c' },
    ]);
  });
});

describe('acquisition defaults (#33)', () => {
  it('reads effective defaults: null clients, module-id categories', async () => {
    const service = createDownloadClientService({
      store: createFakeStore(),
      defaultsStore: createFakeDefaultsStore(),
    });
    expect(await service.getDefaults()).toEqual({
      defaultClients: { tv: null, movies: null, music: null, books: null },
      categories: { tv: 'tv', movies: 'movies', music: 'music', books: 'books' },
    });
  });

  it('stores a default client when it names an existing client', async () => {
    const row = seedRow();
    const service = createDownloadClientService({
      store: createFakeStore([row]),
      defaultsStore: createFakeDefaultsStore(),
    });
    const result = await service.updateDefaults({ defaultClients: { tv: row.id } });
    expect(result.defaultClients.tv).toBe(row.id);
    // Untouched modules stay unset.
    expect(result.defaultClients.movies).toBeNull();
  });

  it('rejects a default client that does not exist or is not a UUID', async () => {
    const service = createDownloadClientService({
      store: createFakeStore(),
      defaultsStore: createFakeDefaultsStore(),
    });
    expect(await errorCode(service.updateDefaults({ defaultClients: { tv: randomUUID() } }))).toBe(
      '400:not_found',
    );
    expect(
      await errorCode(service.updateDefaults({ defaultClients: { tv: 'not-a-uuid' } })),
    ).toBe('400:invalid_request');
  });

  it('clears a default client with null', async () => {
    const row = seedRow();
    const store = createFakeStore([row]);
    const defaultsStore = createFakeDefaultsStore();
    const service = createDownloadClientService({ store, defaultsStore });
    await service.updateDefaults({ defaultClients: { tv: row.id } });
    const cleared = await service.updateDefaults({ defaultClients: { tv: null } });
    expect(cleared.defaultClients.tv).toBeNull();
  });

  it('accepts a category that classifies to its own module — including aliases', async () => {
    const service = createDownloadClientService({
      store: createFakeStore(),
      defaultsStore: createFakeDefaultsStore(),
    });
    const sonarr = await service.updateDefaults({ categories: { tv: 'sonarr' } });
    expect(sonarr.categories.tv).toBe('sonarr');
    // Classification case-folds; the stored value stays as typed.
    const radarr = await service.updateDefaults({ categories: { movies: 'Radarr' } });
    expect(radarr.categories.movies).toBe('Radarr');
  });

  it('rejects a category that classifies to another module, not at all, or malformed', async () => {
    const service = createDownloadClientService({
      store: createFakeStore(),
      defaultsStore: createFakeDefaultsStore(),
    });
    expect(await errorCode(service.updateDefaults({ categories: { tv: 'movies' } }))).toBe(
      '400:invalid_request',
    );
    expect(await errorCode(service.updateDefaults({ categories: { tv: 'random-label' } }))).toBe(
      '400:invalid_request',
    );
    expect(await errorCode(service.updateDefaults({ categories: { tv: '' } }))).toBe(
      '400:invalid_request',
    );
    expect(
      await errorCode(service.updateDefaults({ categories: { tv: 'tv\ninjected' } })),
    ).toBe('400:invalid_request');
  });

  it('restores the module-id default with a null category', async () => {
    const service = createDownloadClientService({
      store: createFakeStore(),
      defaultsStore: createFakeDefaultsStore(),
    });
    await service.updateDefaults({ categories: { tv: 'sonarr' } });
    const cleared = await service.updateDefaults({ categories: { tv: null } });
    expect(cleared.categories.tv).toBe('tv');
  });

  it('deleting a client clears its default-client references', async () => {
    const row = seedRow();
    const store = createFakeStore([row]);
    const defaultsStore = createFakeDefaultsStore();
    const service = createDownloadClientService({ store, defaultsStore });
    await service.updateDefaults({ defaultClients: { tv: row.id } });
    await service.remove(row.id);
    const after = await service.getDefaults();
    expect(after.defaultClients.tv).toBeNull();
  });
});