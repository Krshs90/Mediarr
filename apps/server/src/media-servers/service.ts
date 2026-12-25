import type {
  MediaServerDto,
  MediaServerHealth,
  MediaServerRequest,
  MediaServerTestResult,
  MediaServerType,
} from '@mediarr/shared';
import { MEDIA_SERVER_HEALTH } from '@mediarr/shared';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import type { MediaServerRow, MediaServerStore } from './store.js';
import {
  exchangeJellyfinToken,
  probeJellyfin,
  probePlex,
  type HttpFetch,
  type ProbeOutcome,
} from './clients.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class MediaServerError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'MediaServerError';
  }
}

export interface MediaServerServiceDeps {
  store: MediaServerStore;
  /** From CREDENTIAL_KEY; absent means credential operations are refused. */
  credentialKey?: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: HttpFetch;
}

export interface MediaServerService {
  list(): Promise<MediaServerDto[]>;
  create(request: MediaServerRequest): Promise<MediaServerDto>;
  update(id: string, request: MediaServerRequest): Promise<MediaServerDto>;
  remove(id: string): Promise<void>;
  test(id: string): Promise<MediaServerTestResult>;
  testRequest(request: MediaServerRequest): Promise<MediaServerTestResult>;
}

function toDto(row: MediaServerRow): MediaServerDto {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    url: row.url,
    createdAt: row.createdAt.toISOString(),
    health: parseHealth(row.health),
  };
}

/** jsonb is untyped at the DB boundary — expose only well-shaped outcomes. */
function parseHealth(value: unknown): MediaServerHealth | null {
  const parsed = MEDIA_SERVER_HEALTH.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Accepts only plain http(s) origins, rejecting embedded userinfo, queries
 * and fragments so a stored URL can't smuggle credentials or redirect the
 * probe elsewhere. Trailing slash is normalized away.
 */
export function normalizeServerUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new MediaServerError(400, 'invalid_request');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new MediaServerError(400, 'invalid_request');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new MediaServerError(400, 'invalid_request');
  }
  return url.href.replace(/\/+$/, '');
}

function hasCredentialInput(request: MediaServerRequest): boolean {
  return (
    request.token !== undefined || request.username !== undefined || request.password !== undefined
  );
}

export function createMediaServerService(deps: MediaServerServiceDeps): MediaServerService {
  const fetchImpl: HttpFetch = deps.fetchImpl ?? globalThis.fetch;

  function requireCredentialKey(): string {
    if (!deps.credentialKey) {
      throw new MediaServerError(503, 'credential_key_required');
    }
    return deps.credentialKey;
  }

  /**
   * Turns a request's credential fields into the plaintext to encrypt:
   * the Plex token, a Jellyfin API key, or — for Jellyfin username/password
   * — a token exchanged server-side so the password is never stored.
   */
  async function resolveCredentialPlaintext(
    type: MediaServerType,
    request: MediaServerRequest,
  ): Promise<string> {
    if (type === 'plex') {
      if (!request.token) {
        throw new MediaServerError(400, 'credential_required');
      }
      return request.token;
    }
    if (request.token) {
      return request.token;
    }
    if (request.username && request.password) {
      const url = normalizeServerUrl(request.url);
      const outcome = await exchangeJellyfinToken(url, request.username, request.password, fetchImpl);
      if (!outcome.ok || !outcome.token) {
        throw new MediaServerError(
          outcome.message === 'invalid_credentials' ? 400 : 502,
          outcome.message === 'invalid_credentials' ? 'invalid_credentials' : 'credential_exchange_failed',
        );
      }
      return outcome.token;
    }
    throw new MediaServerError(400, 'credential_required');
  }

  async function probe(type: MediaServerType, url: string, token: string): Promise<ProbeOutcome> {
    return type === 'plex'
      ? probePlex(url, token, fetchImpl)
      : probeJellyfin(url, token, fetchImpl);
  }

  return {
    async list() {
      const rows = await deps.store.list();
      return rows.map(toDto);
    },

    async create(request) {
      const key = requireCredentialKey();
      const url = normalizeServerUrl(request.url);
      const plaintext = await resolveCredentialPlaintext(request.type, request);
      const row = await deps.store.insert({
        name: request.name.trim(),
        type: request.type,
        url,
        credential: encryptSecret(key, plaintext),
      });
      return toDto(row);
    },

    async update(id, request) {
      const key = requireCredentialKey();
      const existing = await deps.store.getById(id);
      if (!existing) {
        throw new MediaServerError(404, 'not_found');
      }
      const url = normalizeServerUrl(request.url);
      const typeChanged = existing.type !== request.type;
      let credential = existing.credential;
      if (hasCredentialInput(request)) {
        const plaintext = await resolveCredentialPlaintext(request.type, request);
        credential = encryptSecret(key, plaintext);
      } else if (credential === null || typeChanged) {
        // A stored credential belongs to the old integration; switching type
        // requires supplying the new one.
        throw new MediaServerError(400, 'credential_required');
      }
      const row = await deps.store.update(id, {
        name: request.name.trim(),
        type: request.type,
        url,
        credential,
      });
      if (!row) {
        throw new MediaServerError(404, 'not_found');
      }
      // The stored outcome describes the old configuration; drop it so the UI
      // can't show a healthy badge for a server that just changed.
      await deps.store.setHealth(id, null);
      return toDto(row);
    },

    async remove(id) {
      const removed = await deps.store.remove(id);
      if (!removed) {
        throw new MediaServerError(404, 'not_found');
      }
    },

    async test(id) {
      requireCredentialKey();
      const row = await deps.store.getById(id);
      if (!row) {
        throw new MediaServerError(404, 'not_found');
      }
      if (!row.credential) {
        throw new MediaServerError(400, 'credential_required');
      }
      const probed = { type: row.type, url: row.url, credential: row.credential };
      const token = decryptSecret(requireCredentialKey(), row.credential);
      const outcome = await probe(row.type, row.url, token);
      const result = outcomeToResult(outcome);
      // Persist so the health sweep and the UI share one source of truth —
      // unless the row was edited while the probe ran.
      await deps.store.setHealth(id, { ...result, checkedAt: new Date().toISOString() }, probed);
      return result;
    },

    async testRequest(request) {
      requireCredentialKey();
      const url = normalizeServerUrl(request.url);
      const plaintext = await resolveCredentialPlaintext(request.type, request);
      const outcome = await probe(request.type, url, plaintext);
      return outcomeToResult(outcome);
    },
  };
}

function outcomeToResult(outcome: ProbeOutcome): MediaServerTestResult {
  if (!outcome.ok) {
    return { ok: false, message: outcome.message };
  }
  return {
    ok: true,
    serverName: outcome.serverName,
    version: outcome.version,
  };
}