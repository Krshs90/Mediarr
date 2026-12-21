/**
 * Indexer search fan-out (issue #78): one query across every enabled
 * indexer, merged and deduplicated — the in-process equivalent of Prowlarr's
 * app sync. Per-indexer failures are isolated: a bad key or rate limit on
 * one indexer never sinks the search; it lands in the response's errors
 * array as a static reason code.
 */
import type { IndexerRelease, IndexerSearchResponse } from '@mediarr/shared';
import { INDEXER_MEDIA_TYPE_CATEGORIES } from '@mediarr/shared';
import type { HttpFetch } from '../media-servers/clients.js';
import { decryptSecret } from '../lib/crypto.js';
import { definitionNeedsSolver } from './definitions/registry.js';
import { indexerFailureCode } from './providers/contract.js';
import { resolveProvider } from './providers/registry.js';
import { IndexerError } from './service.js';
import { withSolverFetch, type IndexerSolverSettingsStore } from './solver.js';
import type { IndexerRow, IndexerStore } from './store.js';

export interface IndexerSearchInput {
  query: string;
  mediaType: string;
  limit?: number;
}

export interface IndexerSearchServiceDeps {
  store: IndexerStore;
  /** From CREDENTIAL_KEY; without it no indexer key can be decrypted. */
  credentialKey?: string;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: HttpFetch;
  /**
   * FlareSolverr solver settings (M17 slice E, #245); absent = the solver
   * is disabled and every search fetch stays direct.
   */
  solverSettings?: IndexerSolverSettingsStore;
}

export interface IndexerSearchService {
  search(request: IndexerSearchInput): Promise<IndexerSearchResponse>;
}

/**
 * The categories an indexer contributes for this search: its configured
 * list intersected with the media-type mapping, or — when no categories
 * are configured — the full mapping. An empty intersection means the
 * indexer carries no such content and is skipped without a request.
 */
export function effectiveCategories(row: IndexerRow, mapped: number[]): number[] {
  const configured = Array.isArray(row.categories)
    ? row.categories.filter((value): value is number => typeof value === 'number')
    : [];
  if (configured.length === 0) {
    return mapped;
  }
  const allowed = new Set(configured);
  return mapped.filter((category) => allowed.has(category));
}

type Outcome =
  | { kind: 'skip' }
  | { kind: 'ok'; releases: IndexerRelease[] }
  | { kind: 'fail'; code: string };

async function runOne(
  row: IndexerRow,
  mapped: number[],
  request: IndexerSearchInput,
  credentialKey: string | undefined,
  fetchImpl: HttpFetch,
  solverUrl: string | undefined,
): Promise<Outcome> {
  // M17 slice B (#242): dispatch through the provider registry. An
  // unregistered protocol is a static per-row failure — no request is
  // made and no other indexer is affected.
  const provider = resolveProvider(row.protocol);
  if (!provider) {
    return { kind: 'fail', code: 'unsupported_protocol' };
  }
  // The #78 category gate applies to category-aware providers only: rss
  // feeds carry no category vocabulary (#243), so configured categories
  // never skip a feed indexer — relevance comes from the feed itself.
  const categoryAware = provider.categoryAware !== false;
  const categories = categoryAware ? effectiveCategories(row, mapped) : [];
  if (categoryAware && categories.length === 0) {
    return { kind: 'skip' };
  }
  try {
    // The key travels to the indexer as a query parameter; plaintext
    // exists only for the duration of the request. Public indexers (#238)
    // store no key and are queried anonymously — search() has already
    // refused the fan-out when a stored key exists without the credential
    // key, and decrypting per row keeps one tampered ciphertext from
    // sinking the whole search.
    const apiKey =
      row.apiKey !== null && credentialKey !== undefined
        ? decryptSecret(credentialKey, row.apiKey)
        : undefined;
    const releases = await provider.search(
      {
        baseUrl: row.baseUrl,
        apiKey,
        categories,
        query: request.query,
        limit: request.limit,
        // The scraper provider (#244) resolves its definition from the row
        // and maps the media type to the site's category vocabulary; the
        // wire providers ignore both fields.
        definition: row.definition ?? undefined,
        mediaType: request.mediaType,
      },
      {
        // The solver wrapper (#245): challenge-shaped rejections retry
        // through the configured solver; without one the fetch is direct.
        fetchImpl: withSolverFetch(fetchImpl, {
          solverUrl,
          needsSolver: definitionNeedsSolver(row.definition ?? undefined),
        }),
      },
    );
    return { kind: 'ok', releases };
  } catch (error) {
    return { kind: 'fail', code: indexerFailureCode(error) };
  }
}

export function createIndexerSearchService(deps: IndexerSearchServiceDeps): IndexerSearchService {
  const fetchImpl: HttpFetch = deps.fetchImpl ?? globalThis.fetch;

  return {
    async search(request) {
      const mapped = INDEXER_MEDIA_TYPE_CATEGORIES[request.mediaType];
      if (!mapped) {
        throw new IndexerError(400, 'unsupported_media_type');
      }
      const credentialKey = deps.credentialKey;
      const rows = (await deps.store.list()).filter((row) => row.enabled);
      // The credential key exists to decrypt stored keys. A fleet of public
      // (keyless) indexers (#238) needs none; when any indexer stores a
      // key, a missing credential key is the same global 503 as before (#78).
      if (!credentialKey && rows.some((row) => row.apiKey !== null)) {
        throw new IndexerError(503, 'credential_key_required');
      }
      // One solver read per search (#245): every row composes over the
      // same configured solver; absent = direct-only, exactly as before.
      const solverUrl = (await deps.solverSettings?.getUrl()) ?? undefined;
      // Fan out in parallel, merge in store order: dedupe must not depend
      // on which indexer happens to answer first.
      const outcomes = await Promise.all(
        rows.map((row) => runOne(row, mapped, request, credentialKey, fetchImpl, solverUrl)),
      );
      const results: IndexerRelease[] = [];
      const errors: IndexerSearchResponse['errors'] = [];
      const seenGuids = new Set<string>();
      const seenUrls = new Set<string>();
      rows.forEach((row, index) => {
        const outcome = outcomes[index];
        if (!outcome) {
          return;
        }
        if (outcome.kind === 'fail') {
          errors.push({ indexerId: row.id, code: outcome.code });
          return;
        }
        if (outcome.kind !== 'ok') {
          return;
        }
        for (const release of outcome.releases) {
          // Best-effort cross-indexer dedupe: the same release usually
          // shares an info-hash guid; NZB message-ids can differ per
          // indexer, so the download URL is checked too.
          const guid = release.guid?.toLowerCase();
          if ((guid !== undefined && seenGuids.has(guid)) || seenUrls.has(release.downloadUrl)) {
            continue;
          }
          if (guid !== undefined) {
            seenGuids.add(guid);
          }
          seenUrls.add(release.downloadUrl);
          results.push(release);
        }
      });
      // The limit caps the merged response; indexers were asked for the
      // same cap, so this only trims duplicates-of-interest edge cases.
      return {
        results: request.limit === undefined ? results : results.slice(0, request.limit),
        errors,
      };
    },
  };
}