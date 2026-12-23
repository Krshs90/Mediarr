/**
 * FlareSolverr solver integration (M17 slice E, #245): the optional
 * self-hosted challenge solver for Cloudflare-protected indexers. Not a
 * hard dependency — with no solver URL configured, every request stays
 * direct, exactly as before.
 *
 * Three pieces live here:
 * - the settings store (the generic settings table, dot-namespaced key —
 *   the download-import store's posture),
 * - the solver client: one POST /v1 request.get call per target URL,
 *   parsed as data (the solver's response is untrusted content and never
 *   executed), mapping failures to the static codes solver_unreachable
 *   (no working solver endpoint answered) and solver_error (the solver
 *   answered but could not deliver the page),
 * - the fetch wrapper composing over the providers' injectable fetchImpl
 *   (slice B's composition point): direct-first, retrying through the
 *   solver only on a challenge-shaped rejection (403/503 carrying
 *   cf-mitigated) or for a definition that declares needsSolver.
 */
import { eq } from 'drizzle-orm';
import { schema, StoredDataError, type MediarrDb } from '@mediarr/db';
import type { FetchResponse, HttpFetch } from '../media-servers/clients.js';
import { asNonNegativeInt, asRecord, IndexerClientError } from './clients.js';

/** The stored solver base URL — absent means the solver is disabled. */
export const INDEXER_SOLVER_URL_KEY = 'indexers.flare-solverr-url';

/**
 * The solver's own work deadline, sent as maxTimeout. The HTTP abort sits
 * slightly past it so a solver-side timeout surfaces as its own
 * solver_error rather than being cut into solver_unreachable.
 */
export const SOLVER_TIMEOUT_MS = 30_000;
const SOLVER_ABORT_TIMEOUT_MS = SOLVER_TIMEOUT_MS + 5_000;

export interface IndexerSolverSettingsStore {
  /** The configured solver base URL; null = the solver is disabled. */
  getUrl(): Promise<string | null>;
  /** Store the base URL; null removes it (disabling the solver). */
  setUrl(url: string | null): Promise<void>;
}

export function createIndexerSolverSettingsStore(db: MediarrDb): IndexerSolverSettingsStore {
  return {
    async getUrl() {
      const [row] = await db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, INDEXER_SOLVER_URL_KEY))
        .limit(1);
      if (!row) {
        return null;
      }
      // The value is jsonb and only this store writes it, so a non-string
      // means data corruption, not user error (the download-import store's
      // posture).
      if (typeof row.value !== 'string') {
        throw new StoredDataError(
          `invalid_setting.${INDEXER_SOLVER_URL_KEY}`,
          `Stored ${INDEXER_SOLVER_URL_KEY} setting is not a string`,
        );
      }
      return row.value;
    },

    async setUrl(url) {
      if (url === null) {
        await db.delete(schema.settings).where(eq(schema.settings.key, INDEXER_SOLVER_URL_KEY));
        return;
      }
      await db
        .insert(schema.settings)
        .values({ key: INDEXER_SOLVER_URL_KEY, value: url })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: url, updatedAt: new Date() },
        });
    },
  };
}

/**
 * The solver command endpoint: the configured base with /v1 appended —
 * FlareSolverr's single command path. A base that already carries /v1 (a
 * reverse-proxy setup) is used as-is so the path is never doubled, the
 * same idiom as the torznab api path.
 */
export function solverEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return trimmed.endsWith('/v1') ? trimmed : `${trimmed}/v1`;
}

/**
 * The challenge shape (#245): a 403/503 carrying cf-mitigated is
 * Cloudflare's managed-challenge rejection — the wall a browser solve
 * clears. Presence is the signal; the value (challenge, managed_challenge)
 * is not inspected.
 */
function isChallengeResponse(res: FetchResponse): boolean {
  if (res.status !== 403 && res.status !== 503) {
    return false;
  }
  const mitigated = res.headers.get('cf-mitigated');
  return mitigated !== null && mitigated.trim() !== '';
}

/**
 * A solved page as a FetchResponse: the solver's status/headers become the
 * response's, and its body is the page text — json() parses it exactly as
 * a real Response would. Header names are lowercased for the
 * case-insensitive get() the wire code relies on.
 */
function toFetchResponse(
  status: number,
  headerSource: Record<string, unknown>,
  body: string,
): FetchResponse {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(headerSource)) {
    if (typeof value === 'string') {
      headers[name.toLowerCase()] = value;
    }
  }
  return {
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: async () => JSON.parse(body),
    text: async () => body,
  };
}

/**
 * One solver round trip: POST /v1 with cmd request.get for the target URL.
 * The response is untrusted content — parsed as data (JSON envelope →
 * solution fields), never executed. Every failure is a static code:
 * solver_unreachable when no working solver endpoint answered (network
 * failure, timeout, non-2xx), solver_error when the solver answered but
 * the page could not be delivered (status error, wrong shape, missing
 * body).
 */
async function fetchViaSolver(
  solverBaseUrl: string,
  targetUrl: string,
  fetchImpl: HttpFetch,
): Promise<FetchResponse> {
  let res: FetchResponse;
  try {
    res = await fetchImpl(solverEndpoint(solverBaseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cmd: 'request.get',
        url: targetUrl,
        maxTimeout: SOLVER_TIMEOUT_MS,
      }),
      // The caller's init signal is deliberately not forwarded: fetchFeed's
      // 10s probe timeout would cut a browser solve short, so the solver
      // runs on its own deadline (aborted slightly past its maxTimeout).
      signal: AbortSignal.timeout(SOLVER_ABORT_TIMEOUT_MS),
    });
  } catch {
    throw new IndexerClientError('solver_unreachable');
  }
  if (res.status < 200 || res.status >= 300) {
    throw new IndexerClientError('solver_unreachable');
  }
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    throw new IndexerClientError('solver_error');
  }
  const envelope = asRecord(parsed);
  if (envelope['status'] !== 'ok') {
    throw new IndexerClientError('solver_error');
  }
  const solution = asRecord(envelope['solution']);
  const body = solution['response'];
  if (typeof body !== 'string') {
    throw new IndexerClientError('solver_error');
  }
  // The solved page's own status passes through (a 404 page stays a 404);
  // missing or nonsensical values default to 200 — the solver delivered a
  // body, which is the only fact established here.
  const solvedStatus = asNonNegativeInt(solution['status']);
  const status =
    solvedStatus !== null && solvedStatus >= 100 && solvedStatus <= 599 ? solvedStatus : 200;
  return toFetchResponse(status, asRecord(solution['headers']), body);
}

export interface SolverFetchOptions {
  /** The configured solver base URL; undefined = the solver is disabled. */
  solverUrl?: string;
  /** The row's definition declares the site Cloudflare-challenged (#245). */
  needsSolver: boolean;
}

/**
 * The solver wrapper over a provider's fetchImpl (slice B's composition
 * point). With the solver disabled the impl passes through untouched, so
 * every unconfigured deployment behaves exactly as before. Configured:
 * - a needsSolver definition goes straight to the solver — a direct
 *   attempt on a known challenge site only burns a request the wall
 *   rejects anyway;
 * - everything else stays direct-first (non-CF traffic never reaches the
 *   solver) and retries through the solver only on a challenge-shaped
 *   rejection. A solver failure there replaces the direct rejection: the
 *   health codes must say the solver is the problem, not the indexer
 *   (#240's lesson).
 */
export function withSolverFetch(fetchImpl: HttpFetch, options: SolverFetchOptions): HttpFetch {
  const { solverUrl } = options;
  if (solverUrl === undefined) {
    return fetchImpl;
  }
  return async (url, init) => {
    if (options.needsSolver) {
      return fetchViaSolver(solverUrl, url, fetchImpl);
    }
    const res = await fetchImpl(url, init);
    if (isChallengeResponse(res)) {
      return fetchViaSolver(solverUrl, url, fetchImpl);
    }
    return res;
  };
}