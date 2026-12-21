/**
 * Indexer provider contract (M17 slice B, issue #242). Every indexer
 * protocol is a provider module implementing search + health probe; the
 * search fan-out (search.ts), the CRUD probe (service.ts) and — through
 * service.test — the health sweep (jobs/indexer-health.ts) resolve
 * providers by row.protocol through the registry instead of branching
 * inline. Adding a protocol is a new provider module plus a registry
 * entry — the fan-out, probe and sweep code never changes.
 *
 * The torznab/newznab providers wrap the shared api?t= wire core in
 * ../clients.ts (the #77 entry points, moved behavior-preservingly);
 * providers whose probe is not a minimal search (rss feeds, scraped
 * pages, solver wrappers — slices C–E) implement probe on their own
 * terms. The contract only asks for a static-code outcome.
 */
import type { IndexerProtocol, IndexerRelease } from '@mediarr/shared';
import type { HttpFetch } from '../../media-servers/clients.js';
import { IndexerClientError, type IndexerSearchRequest } from '../clients.js';

/**
 * What a provider runs against. fetchImpl stays injectable end to end
 * (fixture tests today; slice E's FlareSolverr wrapper composes over it).
 */
export interface IndexerProviderDeps {
  fetchImpl: HttpFetch;
}

/** The row's protocol-relevant configuration a provider probe needs. */
export interface IndexerProbeConfig {
  /** Normalized indexer base URL (normalizeIndexerUrl in service.ts). */
  baseUrl: string;
  /** Protocol secret — the indexer API key today (#238); absent = anonymous. */
  apiKey?: string;
  categories: number[];
  /**
   * Built-in scraper definition id (M17 slice D, #244) — the scraper
   * probe resolves its definition through this; other providers ignore it.
   */
  definition?: string;
}

/**
 * A probe outcome without the row name: service.test stamps the name
 * (healthy) and checkedAt, and persists the IndexerTestResult (#79).
 */
export type IndexerProbeOutcome = { ok: true } | { ok: false; message: string };

export interface IndexerProvider {
  readonly protocol: IndexerProtocol;
  /**
   * Whether the provider filters searches by category ids — the #78
   * intersection gate in search.ts. Defaults to true. Feed providers set
   * false: a raw rss feed carries no category vocabulary, so the gate must
   * never skip it (#243 — media-type relevance comes from which feed the
   * user configures).
   */
  readonly categoryAware?: boolean;
  search(request: IndexerSearchRequest, deps: IndexerProviderDeps): Promise<IndexerRelease[]>;
  /**
   * The health probe (#79): the cheapest request that still exercises
   * connectivity, the secret and the response shape. Expected failures
   * resolve as static-code outcomes — they are never thrown; callers keep
   * a generic catch as a safety net for unexpected errors.
   */
  probe(config: IndexerProbeConfig, deps: IndexerProviderDeps): Promise<IndexerProbeOutcome>;
}

/** The probe runs a minimal real search (moved here from service.ts, #79). */
export const HEALTH_PROBE_QUERY = 'mediarr';

/**
 * The probe request for providers whose health check IS a minimal search
 * (torznab/newznab): a real query at limit 1 with the configured
 * categories. A valid-but-empty feed is a healthy indexer.
 */
export function probeSearchRequest(config: IndexerProbeConfig): IndexerSearchRequest {
  return {
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    categories: config.categories,
    query: HEALTH_PROBE_QUERY,
    limit: 1,
  };
}

/**
 * IndexerClientError codes pass through; anything else is the generic
 * static fallback. One mapping shared by the provider probes and the
 * fan-out/probe callers — replaces per-site instanceof checks.
 */
export function indexerFailureCode(error: unknown): string {
  return error instanceof IndexerClientError ? error.code : 'search_failed';
}
