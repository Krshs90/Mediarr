import type {
  DownloadAcquisitionDefaults,
  DownloadAcquisitionDefaultsRequest,
  DownloadClientDto,
  DownloadClientHealth,
  DownloadClientRequest,
  DownloadClientTestResult,
  DownloadClientType,
  RemotePathMapping,
  TorrentAddRequest,
  TorrentAddResult,
  TorrentDto,
} from '@mediarr/shared';
import { DOWNLOAD_CLIENT_HEALTH, REMOTE_PATH_MAPPING, ROOT_FOLDER_MODULE } from '@mediarr/shared';
import { z } from 'zod';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { classifyCategory } from '../download-import/categories.js';
import type { HttpFetch } from '../media-servers/clients.js';
import {
  createTransmissionClient,
  DownloadClientRpcError,
  type DownloadClient,
  type DownloadClientFile,
  type DownloadClientOptions,
} from './clients.js';
import { createQbittorrentClient } from './qbittorrent.js';
import type { DownloadDefaultsStore } from './settings.js';
import type { DownloadClientRow, DownloadClientStore } from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class DownloadClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'DownloadClientError';
  }
}

export interface DownloadClientServiceDeps {
  store: DownloadClientStore;
  /** Acquisition defaults (per-module default client + category, #33). */
  defaultsStore: DownloadDefaultsStore;
  /** From CREDENTIAL_KEY; absent means credential operations are refused. */
  credentialKey?: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: HttpFetch;
}

export interface DownloadClientService {
  list(): Promise<DownloadClientDto[]>;
  create(request: DownloadClientRequest): Promise<DownloadClientDto>;
  update(id: string, request: DownloadClientRequest): Promise<DownloadClientDto>;
  remove(id: string): Promise<void>;
  test(id: string): Promise<DownloadClientTestResult>;
  testRequest(request: DownloadClientRequest): Promise<DownloadClientTestResult>;
  /** Effective acquisition defaults (#33). */
  getDefaults(): Promise<DownloadAcquisitionDefaults>;
  updateDefaults(request: DownloadAcquisitionDefaultsRequest): Promise<DownloadAcquisitionDefaults>;
  listTorrents(clientId: string): Promise<TorrentDto[]>;
  /** The files of one torrent, relative to its downloadPath (import pipeline). */
  listTorrentFiles(clientId: string, torrentId: string): Promise<DownloadClientFile[]>;
  addTorrent(clientId: string, request: TorrentAddRequest): Promise<TorrentAddResult>;
  pauseTorrent(clientId: string, torrentId: string): Promise<void>;
  resumeTorrent(clientId: string, torrentId: string): Promise<void>;
  removeTorrent(clientId: string, torrentId: string): Promise<void>;
}

/**
 * Per-type client factories. The Record is keyed by DOWNLOAD_CLIENT_TYPE,
 * so a new enum value is a compile error until its factory exists.
 */
const CLIENT_FACTORIES: Record<DownloadClientType, (options: DownloadClientOptions) => DownloadClient> = {
  transmission: createTransmissionClient,
  qbittorrent: createQbittorrentClient,
};

function toDto(row: DownloadClientRow): DownloadClientDto {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    url: row.url,
    username: row.username,
    createdAt: row.createdAt.toISOString(),
    health: parseHealth(row.health),
    seedRatioLimit: row.seedRatioLimit,
    seedLimitMinutes: row.seedLimitMinutes,
    remotePathMappings: parseRemotePathMappings(row.remotePathMappings),
  };
}

/** jsonb is untyped at the DB boundary — expose only well-shaped outcomes. */
function parseHealth(value: unknown): DownloadClientHealth | null {
  const parsed = DOWNLOAD_CLIENT_HEALTH.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** jsonb is untyped at the DB boundary — a malformed stored list reads as no mappings. */
function parseRemotePathMappings(value: unknown): RemotePathMapping[] {
  const parsed = z.array(REMOTE_PATH_MAPPING).safeParse(value);
  return parsed.success ? parsed.data : [];
}

/**
 * Accepts only plain http(s) origins, rejecting embedded userinfo, queries
 * and fragments so a stored URL can't smuggle credentials or redirect the
 * probe elsewhere. Trailing slash is normalized away. Mirrors the
 * media-server URL rules (normalizeServerUrl) with this service's error type.
 */
export function normalizeClientUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new DownloadClientError(400, 'invalid_request');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new DownloadClientError(400, 'invalid_request');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new DownloadClientError(400, 'invalid_request');
  }
  return url.href.replace(/\/+$/, '');
}

/**
 * Raw CR/LF would split qBittorrent's multi-URL add form and corrupt its
 * multipart encoding; no legitimate link, category or path carries them.
 */
function rejectLineBreaks(value: string): void {
  if (/[\r\n]/.test(value)) {
    throw new DownloadClientError(400, 'invalid_request');
  }
}

/**
 * Validates the add-torrent link: a magnet URI, or an http(s) URL without
 * userinfo (the client fetches the URL itself; a path on its host is not
 * meaningful from here). Query and fragment are legitimate torrent-URL
 * parts (tracker announce params) and stay allowed.
 */
export function validateTorrentLink(link: string): void {
  rejectLineBreaks(link);
  if (link.startsWith('magnet:')) {
    if (link.length <= 'magnet:'.length) {
      throw new DownloadClientError(400, 'invalid_request');
    }
    return;
  }
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new DownloadClientError(400, 'invalid_request');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new DownloadClientError(400, 'invalid_request');
  }
  if (url.username || url.password) {
    throw new DownloadClientError(400, 'invalid_request');
  }
}

/**
 * Torrent identifiers are info hashes — 40 hex characters on every client
 * implemented so far (Transmission hashString, qBittorrent hash). Validating
 * the shape here turns a typo into a 400 instead of a silent no-op upstream.
 */
const TORRENT_ID = /^[0-9a-fA-F]{40}$/;

function validateTorrentId(torrentId: string): void {
  if (!TORRENT_ID.test(torrentId)) {
    throw new DownloadClientError(400, 'invalid_request');
  }
}

/**
 * Client ids are UUIDs; checking the shape before the store lookup keeps a
 * malformed default-client reference a 400 instead of a Postgres type error.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Category cap mirrors TORRENT_ADD_REQUEST's category limit. */
const CATEGORY_MAX_LENGTH = 100;

/**
 * Validates a category default (#33): it must classify back to the SAME
 * module in the import pipeline's map (#32) — a grab tagged with it is then
 * always importable into that module's root folders.
 */
function validateCategoryDefault(value: string, moduleId: string): void {
  rejectLineBreaks(value);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > CATEGORY_MAX_LENGTH) {
    throw new DownloadClientError(400, 'invalid_request');
  }
  const classification = classifyCategory(trimmed);
  if (classification.kind !== 'module' || classification.moduleId !== moduleId) {
    throw new DownloadClientError(400, 'invalid_request');
  }
}

/**
 * Remote path mapping semantics (#336), on top of the request schema's
 * shape caps: both paths must be absolute — the server and its download
 * clients run on Linux path semantics — line-break-free like every other
 * path-ish field, trimmed with trailing separators stripped so matching
 * is unambiguous, and no two entries may share a client-path prefix:
 * longest-prefix matching could not pick between them.
 */
export function normalizeRemotePathMappings(
  mappings: RemotePathMapping[],
): RemotePathMapping[] {
  const seen = new Set<string>();
  return mappings.map((mapping) => {
    const clientPath = normalizeMappingPath(mapping.clientPath);
    const serverPath = normalizeMappingPath(mapping.serverPath);
    // A client path of '/' would match every path — a configuration
    // mistake, not a mapping. As the server path it is a real target.
    if (clientPath === '/' || seen.has(clientPath)) {
      throw new DownloadClientError(400, 'invalid_request');
    }
    seen.add(clientPath);
    return { clientPath, serverPath };
  });
}

function normalizeMappingPath(value: string): string {
  rejectLineBreaks(value);
  const trimmed = value.trim();
  if (!trimmed.startsWith('/')) {
    throw new DownloadClientError(400, 'invalid_request');
  }
  const stripped = trimmed.replace(/\/+$/, '');
  return stripped === '' ? '/' : stripped;
}

/** The credential pair rule: both fields or neither, never one alone. */
function resolveCredentialPair(
  request: DownloadClientRequest,
): { username: string; password: string } | null {
  const { username, password } = request;
  if ((username === undefined) !== (password === undefined)) {
    throw new DownloadClientError(400, 'credential_required');
  }
  if (username === undefined || password === undefined) {
    return null;
  }
  return { username, password };
}

export function createDownloadClientService(deps: DownloadClientServiceDeps): DownloadClientService {
  const fetchImpl: HttpFetch = deps.fetchImpl ?? globalThis.fetch;

  function requireCredentialKey(): string {
    if (!deps.credentialKey) {
      throw new DownloadClientError(503, 'credential_key_required');
    }
    return deps.credentialKey;
  }

  function clientFor(row: DownloadClientRow): DownloadClient {
    // A stored password can only be opened with the credential key; an
    // unauthenticated client needs no key.
    const password =
      row.password === null ? null : decryptSecret(requireCredentialKey(), row.password);
    const factory = CLIENT_FACTORIES[row.type];
    return factory({
      url: row.url,
      username: row.username,
      password,
      fetchImpl,
    });
  }

  /** Runs one operation against a stored client, mapping RPC failures to 502. */
  async function withClient<T>(clientId: string, run: (client: DownloadClient) => Promise<T>): Promise<T> {
    const row = await deps.store.getById(clientId);
    if (!row) {
      throw new DownloadClientError(404, 'not_found');
    }
    const client = clientFor(row);
    try {
      return await run(client);
    } catch (error) {
      if (error instanceof DownloadClientRpcError) {
        throw new DownloadClientError(502, error.code);
      }
      throw error;
    }
  }

  async function probeOutcome(client: DownloadClient): Promise<DownloadClientTestResult> {
    const outcome = await client.probe();
    if (!outcome.ok) {
      return { ok: false, message: outcome.message };
    }
    return { ok: true, version: outcome.version };
  }

  return {
    async list() {
      const rows = await deps.store.list();
      return rows.map(toDto);
    },

    async create(request) {
      const url = normalizeClientUrl(request.url);
      const pair = resolveCredentialPair(request);
      let username: string | null = null;
      let password: string | null = null;
      if (pair !== null) {
        username = pair.username;
        password = encryptSecret(requireCredentialKey(), pair.password);
      }
      // Remote path mappings (#336): omitted reads as no mappings — the
      // common case is a client sharing the server's paths 1:1.
      const remotePathMappings =
        request.remotePathMappings === undefined
          ? []
          : normalizeRemotePathMappings(request.remotePathMappings);
      const row = await deps.store.insert({
        name: request.name.trim(),
        type: request.type,
        url,
        username,
        password,
        seedRatioLimit: request.seedRatioLimit ?? null,
        seedLimitMinutes: request.seedLimitMinutes ?? null,
        remotePathMappings,
      });
      return toDto(row);
    },

    async update(id, request) {
      const existing = await deps.store.getById(id);
      if (!existing) {
        throw new DownloadClientError(404, 'not_found');
      }
      const url = normalizeClientUrl(request.url);
      const typeChanged = existing.type !== request.type;
      const pair = resolveCredentialPair(request);
      let username = existing.username;
      let password = existing.password;
      if (pair !== null) {
        username = pair.username;
        password = encryptSecret(requireCredentialKey(), pair.password);
      } else if ((typeChanged || url !== existing.url) && password !== null) {
        // A stored credential belongs to the integration and address it was
        // entered for; changing either requires supplying it again, so it is
        // never sent to a different host (#295).
        throw new DownloadClientError(400, 'credential_required');
      }
      // Seed limits (#33): an omitted field keeps the stored value, null
      // clears it (the request schema already enforced shape and positivity).
      const seedRatioLimit =
        request.seedRatioLimit === undefined ? existing.seedRatioLimit : request.seedRatioLimit;
      const seedLimitMinutes =
        request.seedLimitMinutes === undefined
          ? existing.seedLimitMinutes
          : request.seedLimitMinutes;
      // Remote path mappings (#336): an omitted field keeps the stored
      // list — re-parsed, so a hand-edited row is normalized away — and
      // an explicit array replaces it; an empty one clears.
      const remotePathMappings =
        request.remotePathMappings === undefined
          ? parseRemotePathMappings(existing.remotePathMappings)
          : normalizeRemotePathMappings(request.remotePathMappings);
      const row = await deps.store.update(id, {
        name: request.name.trim(),
        type: request.type,
        url,
        username,
        password,
        seedRatioLimit,
        seedLimitMinutes,
        remotePathMappings,
      });
      if (!row) {
        throw new DownloadClientError(404, 'not_found');
      }
      // The stored outcome describes the old configuration; drop it so the UI
      // can't show a healthy badge for a client that just changed.
      await deps.store.setHealth(id, null);
      return toDto(row);
    },

    async remove(id) {
      const removed = await deps.store.remove(id);
      if (!removed) {
        throw new DownloadClientError(404, 'not_found');
      }
      // Acquisition defaults pointing at the deleted client resolve to
      // "no default" instead of dangling (#33).
      await deps.defaultsStore.clearClientReferences(id);
    },

    async test(id) {
      const row = await deps.store.getById(id);
      if (!row) {
        throw new DownloadClientError(404, 'not_found');
      }
      const { type, url, username, password } = row;
      const probed = { type, url, username, password };
      const result = await probeOutcome(clientFor(row));
      // Persist so the health sweep and the UI share one source of truth —
      // unless the row was edited while the probe ran.
      await deps.store.setHealth(id, { ...result, checkedAt: new Date().toISOString() }, probed);
      return result;
    },

    async testRequest(request) {
      const url = normalizeClientUrl(request.url);
      const pair = resolveCredentialPair(request);
      const client = CLIENT_FACTORIES[request.type]({
        url,
        username: pair?.username ?? null,
        password: pair?.password ?? null,
        fetchImpl,
      });
      return probeOutcome(client);
    },

    async getDefaults() {
      return deps.defaultsStore.getDefaults();
    },

    async updateDefaults(request) {
      const { defaultClients, categories } = request;
      if (defaultClients !== undefined) {
        for (const moduleId of ROOT_FOLDER_MODULE.options) {
          // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by ROOT_FOLDER_MODULE options
          const value = defaultClients[moduleId];
          if (value === undefined) {
            continue;
          }
          if (value !== null) {
            if (!UUID_PATTERN.test(value)) {
              throw new DownloadClientError(400, 'invalid_request');
            }
            if ((await deps.store.getById(value)) === null) {
              throw new DownloadClientError(400, 'not_found');
            }
          }
          await deps.defaultsStore.setDefaultClient(moduleId, value);
        }
      }
      if (categories !== undefined) {
        for (const moduleId of ROOT_FOLDER_MODULE.options) {
          // eslint-disable-next-line security/detect-object-injection -- fixed four-module record keyed by ROOT_FOLDER_MODULE options
          const value = categories[moduleId];
          if (value === undefined) {
            continue;
          }
          if (value !== null) {
            validateCategoryDefault(value, moduleId);
          }
          await deps.defaultsStore.setCategory(moduleId, value);
        }
      }
      return deps.defaultsStore.getDefaults();
    },

    async listTorrents(clientId) {
      return withClient(clientId, async (client) => client.listTorrents());
    },

    async listTorrentFiles(clientId, torrentId) {
      return withClient(clientId, (client) => client.listFiles(torrentId));
    },

    async addTorrent(clientId, request) {
      validateTorrentLink(request.link);
      if (request.category !== undefined) {
        rejectLineBreaks(request.category);
      }
      if (request.path !== undefined) {
        rejectLineBreaks(request.path);
      }
      return withClient(clientId, (client) =>
        client.addTorrent({
          link: request.link,
          ...(request.category !== undefined ? { category: request.category } : {}),
          ...(request.path !== undefined ? { path: request.path } : {}),
          ...(request.paused !== undefined ? { paused: request.paused } : {}),
          ...(request.seedRatioLimit !== undefined
            ? { seedRatioLimit: request.seedRatioLimit }
            : {}),
          ...(request.seedLimitMinutes !== undefined
            ? { seedLimitMinutes: request.seedLimitMinutes }
            : {}),
        }),
      );
    },

    async pauseTorrent(clientId, torrentId) {
      validateTorrentId(torrentId);
      await withClient(clientId, (client) => client.pause([torrentId]));
    },

    async resumeTorrent(clientId, torrentId) {
      validateTorrentId(torrentId);
      await withClient(clientId, (client) => client.resume([torrentId]));
    },

    async removeTorrent(clientId, torrentId) {
      validateTorrentId(torrentId);
      await withClient(clientId, (client) => client.remove([torrentId]));
    },
  };
}