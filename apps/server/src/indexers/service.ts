import type {
  IndexerDto,
  IndexerHealth,
  IndexerProtocol,
  IndexerRequest,
  IndexerTestResult,
} from '@mediarr/shared';
import { INDEXER_HEALTH } from '@mediarr/shared';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import type { HttpFetch } from '../media-servers/clients.js';
import { definitionNeedsSolver, resolveScraperDefinition } from './definitions/registry.js';
import { indexerFailureCode } from './providers/contract.js';
import { resolveProvider } from './providers/registry.js';
import { withSolverFetch, type IndexerSolverSettingsStore } from './solver.js';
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
  /** Test seam for the health probe (#79); defaults to global fetch. */
  fetchImpl?: HttpFetch;
  /**
   * FlareSolverr solver settings (M17 slice E, #245); absent = the solver
   * is disabled and every probe fetch stays direct.
   */
  solverSettings?: IndexerSolverSettingsStore;
  /**
   * Requests a background check of a just-saved indexer: the hourly sweep
   * alone would leave a mistyped URL or key unreported for up to an hour.
   * Must not reject — the row is already saved.
   */
  requestCheck?: (id: string) => Promise<void>;
}

export interface IndexerService {
  list(): Promise<IndexerDto[]>;
  create(request: IndexerRequest): Promise<IndexerDto>;
  update(id: string, request: IndexerRequest): Promise<IndexerDto>;
  remove(id: string): Promise<void>;
  /** Probes connectivity + API validity and persists the outcome (#79). */
  test(id: string): Promise<IndexerTestResult>;
}

/** jsonb is untyped at the DB boundary; corrupt values degrade to null. */
function parseHealth(value: unknown): IndexerHealth | null {
  const parsed = INDEXER_HEALTH.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function toDto(row: IndexerRow): IndexerDto {
  return {
    id: row.id,
    name: row.name,
    protocol: row.protocol,
    definition: row.definition ?? null,
    baseUrl: row.baseUrl,
    // jsonb is untyped at the DB boundary and rows are only ever written
    // from validated input; a malformed value means corruption, so surface
    // an empty list rather than guessing (same posture as parseHealth in
    // media-servers/service.ts).
    categories: Array.isArray(row.categories) ? (row.categories as number[]) : [],
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    health: parseHealth(row.health),
  };
}

/**
 * Accepts only plain http(s) URLs, rejecting embedded userinfo and fragments
 * so a stored URL can't smuggle credentials or redirect the search request
 * elsewhere. Query parameters are protocol-dependent (#243): rss feed URLs
 * commonly carry them (category feeds), while torznab/newznab bases refuse
 * them because the protocol clients append the api path. Paths are allowed —
 * indexer APIs commonly live under one (e.g. https://example.org/api).
 * Trailing slash is normalized away — for query-bearing URLs only off the
 * path, since a query value may legitimately end in a slash.
 */
export function normalizeIndexerUrl(raw: string, protocol?: IndexerProtocol): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new IndexerError(400, 'invalid_request');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new IndexerError(400, 'invalid_request');
  }
  if (url.username || url.password || url.hash) {
    throw new IndexerError(400, 'invalid_request');
  }
  if (url.search !== '' && protocol !== 'rss') {
    throw new IndexerError(400, 'invalid_request');
  }
  return url.search === '' ? url.href.replace(/\/+$/, '') : url.href;
}

export function createIndexerService(deps: IndexerServiceDeps): IndexerService {
  const fetchImpl: HttpFetch = deps.fetchImpl ?? globalThis.fetch;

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

  /**
   * The definition a written row carries (#244): a scraper row must name
   * a built-in definition — the settings UI lists them, so only a raw API
   * client can send a missing or unknown id — and every other protocol
   * carries none.
   */
  function definitionForWrite(request: IndexerRequest): string | null {
    if (request.protocol !== 'scraper') {
      if (request.definition !== undefined) {
        throw new IndexerError(400, 'invalid_request');
      }
      return null;
    }
    const definition = resolveScraperDefinition(request.definition);
    if (definition === undefined) {
      throw new IndexerError(400, 'invalid_request');
    }
    return definition.id;
  }

  return {
    async list() {
      const rows = await deps.store.list();
      return rows.map(toDto);
    },

    async create(request) {
      const baseUrl = normalizeIndexerUrl(request.baseUrl, request.protocol);
      const definition = definitionForWrite(request);
      await assertNameAvailable(request.name, null);
      // Public indexers authenticate nothing and store no key (#238); the
      // credential key is only needed when a key is actually supplied.
      const apiKey =
        request.apiKey === undefined
          ? null
          : encryptSecret(requireCredentialKey(), request.apiKey);
      const row = await deps.store.insert({
        name: request.name,
        protocol: request.protocol,
        definition,
        baseUrl,
        apiKey,
        categories: request.categories,
        enabled: request.enabled,
      });
      if (row.enabled) {
        await deps.requestCheck?.(row.id);
      }
      return toDto(row);
    },

    async update(id, request) {
      const existing = await deps.store.getById(id);
      if (!existing) {
        throw new IndexerError(404, 'not_found');
      }
      const baseUrl = normalizeIndexerUrl(request.baseUrl, request.protocol);
      const definition = definitionForWrite(request);
      // Keeping this indexer's own name is not a conflict with itself.
      await assertNameAvailable(request.name, id);
      // Omitting apiKey keeps the stored ciphertext — null (a public
      // indexer, #238) stays null; the same posture as the media-server
      // credential on edit.
      const apiKey =
        request.apiKey === undefined
          ? existing.apiKey
          : encryptSecret(requireCredentialKey(), request.apiKey);
      const row = await deps.store.update(id, {
        name: request.name,
        protocol: request.protocol,
        definition,
        baseUrl,
        apiKey,
        categories: request.categories,
        enabled: request.enabled,
      });
      if (!row) {
        throw new IndexerError(404, 'not_found');
      }
      // The stored URL or key may have just changed, so a previous healthy
      // badge no longer describes this configuration (same posture as the
      // media-server credential on edit).
      await deps.store.setHealth(id, null);
      if (row.enabled) {
        await deps.requestCheck?.(id);
      }
      return toDto(row);
    },

    async remove(id) {
      const removed = await deps.store.remove(id);
      if (!removed) {
        throw new IndexerError(404, 'not_found');
      }
    },

    async test(id) {
      const row = await deps.store.getById(id);
      if (!row) {
        throw new IndexerError(404, 'not_found');
      }
      // A public indexer (#238) is probed anonymously; a stored key still
      // needs the credential key (503 when it's missing).
      const apiKey =
        row.apiKey === null ? undefined : decryptSecret(requireCredentialKey(), row.apiKey);
      // M17 slice B (#242): the probe dispatches through the provider
      // registry; an unregistered protocol is unhealthy with a static
      // code and makes no request.
      const provider = resolveProvider(row.protocol);
      let result: IndexerTestResult;
      if (!provider) {
        result = { ok: false, message: 'unsupported_protocol' };
      } else {
        try {
          // The solver wrapper (#245): a configured FlareSolverr solver
          // takes over challenge-shaped probe rejections; without one the
          // fetch passes through untouched.
          const solverUrl = (await deps.solverSettings?.getUrl()) ?? undefined;
          const outcome = await provider.probe(
            {
              baseUrl: row.baseUrl,
              apiKey,
              categories: Array.isArray(row.categories) ? (row.categories as number[]) : [],
              // The scraper probe resolves its definition through the
              // row (#244); other providers ignore the field.
              definition: row.definition ?? undefined,
            },
            {
              fetchImpl: withSolverFetch(fetchImpl, {
                solverUrl,
                needsSolver: definitionNeedsSolver(row.definition ?? undefined),
              }),
            },
          );
          // A valid feed — even an empty one — proves connectivity, the
          // secret, and the response shape end to end.
          result = outcome.ok
            ? { ok: true, name: row.name }
            : { ok: false, message: outcome.message };
        } catch (error) {
          // Providers resolve expected failures as static-code outcomes;
          // anything thrown here is unexpected. The message never echoes
          // a URL or body.
          result = { ok: false, message: indexerFailureCode(error) };
        }
      }
      // Persist so the health sweep and the UI share one source of truth —
      // unless the indexer was edited while the probe ran: this outcome
      // describes the old configuration, and the edit requested its own check.
      await deps.store.setHealth(id, { ...result, checkedAt: new Date().toISOString() }, row);
      return result;
    },
  };
}