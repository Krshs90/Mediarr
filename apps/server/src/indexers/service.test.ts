import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret } from '../lib/crypto.js';
import { createIndexerService, IndexerError, normalizeIndexerUrl } from './service.js';
import type { IndexerRow, IndexerStore } from './store.js';

const TEST_KEY = '1111111111111111111111111111111111111111111111111111111111111111';
const SECRET = '***';

const BASE_REQUEST = {
  name: 'NZBGeek',
  protocol: 'newznab' as const,
  baseUrl: 'https://indexer.example.org/api',
  apiKey: SECRET,
  categories: [5070],
  enabled: true,
};

function createFakeStore(initial: IndexerRow[] = []): IndexerStore {
  const rows = [...initial];
  return {
    async list() {
      return [...rows];
    },
    async getById(id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async getByName(name) {
      return rows.find((row) => row.name === name) ?? null;
    },
    async insert(row) {
      const created: IndexerRow = {
        id: randomUUID(),
        name: row.name,
        protocol: row.protocol,
        baseUrl: row.baseUrl,
        apiKey: row.apiKey,
        categories: row.categories,
        enabled: row.enabled,
        createdAt: new Date('2026-12-12T00:00:00Z'),
      };
      rows.push(created);
      return { ...created };
    },
    async update(id, patch) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return null;
      if (patch.name !== undefined) row.name = patch.name;
      if (patch.protocol !== undefined) row.protocol = patch.protocol;
      if (patch.baseUrl !== undefined) row.baseUrl = patch.baseUrl;
      if (patch.apiKey !== undefined) row.apiKey = patch.apiKey;
      if (patch.categories !== undefined) row.categories = patch.categories;
      if (patch.enabled !== undefined) row.enabled = patch.enabled;
      return { ...row };
    },
    async remove(id) {
      const index = rows.findIndex((row) => row.id === id);
      if (index === -1) return false;
      rows.splice(index, 1);
      return true;
    },
  };
}

function createService(store: IndexerStore) {
  return createIndexerService({ store, credentialKey: TEST_KEY });
}

/** Asserts the service rejects with an IndexerError carrying status and code. */
async function expectIndexerError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(IndexerError);
    const indexerError = error as IndexerError;
    expect(indexerError.status).toBe(status);
    expect(indexerError.code).toBe(code);
    return;
  }
  throw new Error(`Expected the service to reject with ${code}`);
}

/** Asserts the URL normalizer rejects `raw` with 400 invalid_request. */
function expectRejectedUrl(raw: string): void {
  try {
    normalizeIndexerUrl(raw);
  } catch (error) {
    expect(error).toBeInstanceOf(IndexerError);
    const indexerError = error as IndexerError;
    expect(indexerError.status).toBe(400);
    expect(indexerError.code).toBe('invalid_request');
    return;
  }
  throw new Error(`Expected the URL normalizer to reject ${raw}`);
}

describe('indexer service (issue #76)', () => {
  it('creates an indexer with the API key encrypted at rest', async () => {
    const store = createFakeStore();
    const dto = await createService(store).create(BASE_REQUEST);

    expect(dto).toEqual({
      id: dto.id,
      name: 'NZBGeek',
      protocol: 'newznab',
      baseUrl: 'https://indexer.example.org/api',
      categories: [5070],
      enabled: true,
      createdAt: '2026-12-12T00:00:00.000Z',
    });
    expect(dto).not.toHaveProperty('apiKey');

    const [row] = await store.list();
    if (!row) throw new Error('expected the created row');
    expect(row.apiKey).not.toContain(SECRET);
    expect(row.apiKey.split('.')).toHaveLength(3);
    expect(decryptSecret(TEST_KEY, row.apiKey)).toBe(SECRET);
  });

  it('refuses key operations without a credential key', async () => {
    const store = createFakeStore();
    // Built without a credentialKey on purpose — a defaulted helper would
    // silently substitute one.
    const noKey = createIndexerService({ store });
    await expectIndexerError(noKey.create(BASE_REQUEST), 503, 'credential_key_required');

    const dto = await createService(store).create(BASE_REQUEST);
    await expectIndexerError(noKey.update(dto.id, BASE_REQUEST), 503, 'credential_key_required');
  });

  it('requires an API key on create', async () => {
    const store = createFakeStore();
    await expectIndexerError(
      createService(store).create({ ...BASE_REQUEST, apiKey: undefined }),
      400,
      'api_key_required',
    );
  });

  it('rejects duplicate names with 409 name_conflict', async () => {
    const store = createFakeStore();
    const service = createService(store);
    const first = await service.create(BASE_REQUEST);
    await expectIndexerError(
      service.create({ ...BASE_REQUEST, protocol: 'torznab' }),
      409,
      'name_conflict',
    );

    const second = await service.create({ ...BASE_REQUEST, name: 'Second', protocol: 'torznab' });
    // Renaming onto an existing name conflicts; keeping one's own does not.
    await expectIndexerError(
      service.update(second.id, { ...BASE_REQUEST, name: 'NZBGeek' }),
      409,
      'name_conflict',
    );
    const renamed = await service.update(first.id, { ...BASE_REQUEST, enabled: false });
    expect(renamed.name).toBe('NZBGeek');
    expect(renamed.enabled).toBe(false);
  });

  it('keeps the stored API key when an update omits it', async () => {
    const store = createFakeStore();
    const service = createService(store);
    const dto = await service.create(BASE_REQUEST);
    const updated = await service.update(dto.id, {
      ...BASE_REQUEST,
      name: 'Renamed',
      apiKey: undefined,
    });
    expect(updated.name).toBe('Renamed');

    const [row] = await store.list();
    if (!row) throw new Error('expected the stored row');
    expect(decryptSecret(TEST_KEY, row.apiKey)).toBe(SECRET);
  });

  it('re-encrypts a supplied API key on update', async () => {
    const store = createFakeStore();
    const service = createService(store);
    const dto = await service.create(BASE_REQUEST);
    await service.update(dto.id, { ...BASE_REQUEST, apiKey: 'rotated-key' });

    const [row] = await store.list();
    if (!row) throw new Error('expected the stored row');
    expect(decryptSecret(TEST_KEY, row.apiKey)).toBe('rotated-key');
  });

  it('404s on update and remove of unknown ids', async () => {
    const store = createFakeStore();
    const service = createService(store);
    await expectIndexerError(service.update('missing-id', BASE_REQUEST), 404, 'not_found');
    await expectIndexerError(service.remove('missing-id'), 404, 'not_found');
  });

  it('lists rows as DTOs, degrading malformed jsonb to an empty category list', async () => {
    const store = createFakeStore([
      {
        id: 'ix-1',
        name: 'Corrupt',
        protocol: 'torznab',
        baseUrl: 'https://corrupt.example.org',
        apiKey: 'seeded-ciphertext',
        categories: 'not-an-array',
        enabled: false,
        createdAt: new Date('2026-12-12T00:00:00Z'),
      },
    ]);
    const dtos = await createService(store).list();
    expect(dtos).toEqual([
      {
        id: 'ix-1',
        name: 'Corrupt',
        protocol: 'torznab',
        baseUrl: 'https://corrupt.example.org',
        categories: [],
        enabled: false,
        createdAt: '2026-12-12T00:00:00.000Z',
      },
    ]);
  });
});

describe('normalizeIndexerUrl (issue #76)', () => {
  it('keeps paths and strips trailing slashes', () => {
    expect(normalizeIndexerUrl('https://indexer.example.org/api/')).toBe(
      'https://indexer.example.org/api',
    );
    expect(normalizeIndexerUrl('http://indexer.example.org')).toBe('http://indexer.example.org');
    expect(normalizeIndexerUrl('  https://indexer.example.org/api  ')).toBe(
      'https://indexer.example.org/api',
    );
  });

  it('rejects non-http schemes, userinfo, queries, fragments and garbage', () => {
    expectRejectedUrl('ftp://indexer.example.org');
    expectRejectedUrl('https://user:***@indexer.example.org');
    expectRejectedUrl('https://indexer.example.org/?apikey=***');
    expectRejectedUrl('https://indexer.example.org/api#frag');
    expectRejectedUrl('not a url');
  });
});