import type { IndexerDto, IndexerRequest } from '@mediarr/shared';
import { encryptSecret } from '../lib/crypto.js';
import type { IndexerRow, IndexerStore } from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class IndexerError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'IndexerError';
  }
}

export interface IndexerServiceDeps {
  store: IndexerStore;
  /** From CREDENTIAL_KEY; absent means key operations are refused. */
  credentialKey?: string;
}

export interface IndexerService {
  list(): Promise<IndexerDto[]>;
  create(request: IndexerRequest): Promise<IndexerDto>;
  update(id: string, request: IndexerRequest): Promise<IndexerDto>;
  remove(id: string): Promise<void>;
}

function toDto(row: IndexerRow): IndexerDto {
  return {
    id: row.id,
    name: row.name,
    protocol: row.protocol,
    baseUrl: row.baseUrl,
    // jsonb is untyped at the DB boundary and rows are only ever written
    // from validated input; a malformed value means corruption, so surface
    // an empty list rather than guessing (same posture as parseHealth in
    // media-servers/service.ts).
    categories: Array.isArray(row.categories) ? (row.categories as number[]) : [],
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Accepts only plain http(s) URLs, rejecting embedded userinfo, queries and
 * fragments so a stored URL can't smuggle credentials or redirect the search
 * request elsewhere. Paths are allowed — indexer APIs commonly live under one
 * (e.g. https://example.org/api). Trailing slash is normalized away.
 */
export function normalizeIndexerUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new IndexerError(400, 'invalid_request');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new IndexerError(400, 'invalid_request');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new IndexerError(400, 'invalid_request');
  }
  return url.href.replace(/\/+$/, '');
}

export function createIndexerService(deps: IndexerServiceDeps): IndexerService {
  function requireCredentialKey(): string {
    if (!deps.credentialKey) {
      throw new IndexerError(503, 'credential_key_required');
    }
    return deps.credentialKey;
  }

  /** Name uniqueness mirrors quality profiles: checked up front, 409 not 500. */
  async function assertNameAvailable(name: string, exceptId: string | null): Promise<void> {
    const existing = await deps.store.getByName(name);
    if (existing && existing.id !== exceptId) {
      throw new IndexerError(409, 'name_conflict');
    }
  }

  return {
    async list() {
      const rows = await deps.store.list();
      return rows.map(toDto);
    },

    async create(request) {
      const key = requireCredentialKey();
      if (request.apiKey === undefined) {
        throw new IndexerError(400, 'api_key_required');
      }
      const baseUrl = normalizeIndexerUrl(request.baseUrl);
      await assertNameAvailable(request.name, null);
      const row = await deps.store.insert({
        name: request.name,
        protocol: request.protocol,
        baseUrl,
        apiKey: encryptSecret(key, request.apiKey),
        categories: request.categories,
        enabled: request.enabled,
      });
      return toDto(row);
    },

    async update(id, request) {
      const key = requireCredentialKey();
      const existing = await deps.store.getById(id);
      if (!existing) {
        throw new IndexerError(404, 'not_found');
      }
      const baseUrl = normalizeIndexerUrl(request.baseUrl);
      // Keeping this indexer's own name is not a conflict with itself.
      await assertNameAvailable(request.name, id);
      // Omitting apiKey keeps the stored ciphertext — the same posture as
      // the media-server credential on edit.
      const apiKey =
        request.apiKey === undefined ? existing.apiKey : encryptSecret(key, request.apiKey);
      const row = await deps.store.update(id, {
        name: request.name,
        protocol: request.protocol,
        baseUrl,
        apiKey,
        categories: request.categories,
        enabled: request.enabled,
      });
      if (!row) {
        throw new IndexerError(404, 'not_found');
      }
      return toDto(row);
    },

    async remove(id) {
      const removed = await deps.store.remove(id);
      if (!removed) {
        throw new IndexerError(404, 'not_found');
      }
    },
  };
}