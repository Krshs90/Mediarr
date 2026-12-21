/**
 * FlareSolverr solver tests (M17 slice E, #245): endpoint construction,
 * the challenge-shape detection, the direct-first composition and the
 * static solver codes — against recorded solver response fixtures, per
 * the #77 convention (CI never talks to a live solver).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { HttpFetch } from '../media-servers/clients.js';
import { fetchFeed, IndexerClientError } from './clients.js';
import {
  INDEXER_SOLVER_URL_KEY,
  SOLVER_TIMEOUT_MS,
  solverEndpoint,
  withSolverFetch,
} from './solver.js';

const SOLVER_URL = 'http://solver.example.org:8191';
const TARGET_URL = 'https://scraper.example.org/search/abbott/all/';

function fixture(name: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- every call site passes a literal fixture name; the path is anchored to this test file
  return readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');
}

interface FakeReply {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  error?: Error;
}

interface CapturedCall {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/**
 * The fetch double: routes by URL prefix so one double answers both the
 * indexer target and the solver endpoint, recording every call.
 */
function routedFetch(
  routes: { prefix: string; reply: FakeReply }[],
  calls?: CapturedCall[],
): HttpFetch {
  return async (url, init) => {
    calls?.push({ url, method: init?.method, headers: init?.headers, body: init?.body });
    const route = routes.find((candidate) => url.startsWith(candidate.prefix));
    if (!route) {
      throw new Error('unexpected fetch target');
    }
    const reply = route.reply;
    if (reply.error !== undefined) {
      throw reply.error;
    }
    const status = reply.status ?? 200;
    const headers = reply.headers ?? {};
    const body = reply.body ?? '';
    return {
      status,
      headers: { get: (name) => headers[name.toLowerCase()] ?? null },
      json: async () => JSON.parse(body),
      text: async () => body,
    };
  };
}

/** The direct route answers with the Cloudflare challenge shape. */
const CHALLENGE: FakeReply = {
  status: 403,
  headers: { 'cf-mitigated': 'challenge' },
  body: '<html><body>challenge</body></html>',
};

function challengeAndSolver(solverReply: FakeReply, calls?: CapturedCall[]): HttpFetch {
  return routedFetch(
    [
      { prefix: TARGET_URL, reply: CHALLENGE },
      { prefix: SOLVER_URL, reply: solverReply },
    ],
    calls,
  );
}

/** Asserts the fetch rejects with an IndexerClientError carrying `code`. */
async function expectClientError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(IndexerClientError);
    expect((error as IndexerClientError).code).toBe(code);
    return;
  }
  throw new Error(`Expected the fetch to reject with ${code}`);
}

describe('solver endpoint construction (#245)', () => {
  it('appends the /v1 command path exactly once', () => {
    expect(solverEndpoint('http://solver.example.org:8191')).toBe(
      'http://solver.example.org:8191/v1',
    );
    expect(solverEndpoint('http://solver.example.org:8191/')).toBe(
      'http://solver.example.org:8191/v1',
    );
    expect(solverEndpoint('http://host/flaresolverr')).toBe('http://host/flaresolverr/v1');
    // A base that already carries the command path is used as-is.
    expect(solverEndpoint('http://host/flaresolverr/v1')).toBe('http://host/flaresolverr/v1');
  });

  it('keys the setting under the indexers namespace', () => {
    expect(INDEXER_SOLVER_URL_KEY).toBe('indexers.flare-solverr-url');
  });
});

describe('withSolverFetch composition (#245)', () => {
  it('passes the impl through untouched when the solver is disabled', () => {
    const impl: HttpFetch = async () => ({
      status: 200,
      headers: { get: () => null },
      json: async () => ({}),
      text: async () => 'body',
    });
    // Identity: no wrapper exists, so even a needsSolver row stays direct.
    expect(withSolverFetch(impl, { needsSolver: true })).toBe(impl);
  });

  it('keeps a direct success direct — the solver is never called', async () => {
    const calls: CapturedCall[] = [];
    const wrapped = withSolverFetch(
      routedFetch(
        [
          { prefix: TARGET_URL, reply: { body: 'direct body' } },
          { prefix: SOLVER_URL, reply: { body: fixture('solver-success.json') } },
        ],
        calls,
      ),
      { solverUrl: SOLVER_URL, needsSolver: false },
    );
    const res = await wrapped(TARGET_URL);
    expect(await res.text()).toBe('direct body');
    expect(calls.map((call) => call.url)).toEqual([TARGET_URL]);
  });

  it('retries a 403 challenge through the solver and returns the solved page', async () => {
    const calls: CapturedCall[] = [];
    const wrapped = withSolverFetch(
      challengeAndSolver({ body: fixture('solver-success.json') }, calls),
      { solverUrl: SOLVER_URL, needsSolver: false },
    );
    const res = await wrapped(TARGET_URL, { headers: { 'User-Agent': 'mediarr-probe' } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Abbott Elementary');
    // The solved page's headers survive, case-insensitively.
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=UTF-8');
    // The solver call is the recorded request.get shape.
    expect(calls.map((call) => call.url)).toEqual([TARGET_URL, `${SOLVER_URL}/v1`]);
    const solverCall = calls[1];
    expect(solverCall?.method).toBe('POST');
    expect(solverCall?.headers?.['Content-Type']).toBe('application/json');
    expect(JSON.parse(solverCall?.body ?? '{}')).toEqual({
      cmd: 'request.get',
      url: TARGET_URL,
      maxTimeout: SOLVER_TIMEOUT_MS,
    });
  });

  it('treats a 503 challenge the same way', async () => {
    const calls: CapturedCall[] = [];
    const wrapped = withSolverFetch(
      routedFetch(
        [
          {
            prefix: TARGET_URL,
            reply: { status: 503, headers: { 'cf-mitigated': 'managed_challenge' }, body: '' },
          },
          { prefix: SOLVER_URL, reply: { body: fixture('solver-success.json') } },
        ],
        calls,
      ),
      { solverUrl: SOLVER_URL, needsSolver: false },
    );
    const res = await wrapped(TARGET_URL);
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it('does not route a rejection without the challenge shape through the solver', async () => {
    // A 403 with no cf-mitigated header: the wire code's business (fetchFeed
    // maps it to access_denied/invalid_api_key), not the solver's.
    const calls: CapturedCall[] = [];
    const wrapped = withSolverFetch(
      routedFetch([{ prefix: TARGET_URL, reply: { status: 403, body: '' } }], calls),
      { solverUrl: SOLVER_URL, needsSolver: false },
    );
    const res = await wrapped(TARGET_URL);
    expect(res.status).toBe(403);
    expect(calls.map((call) => call.url)).toEqual([TARGET_URL]);
  });

  it('sends a needsSolver row straight to the solver — no direct attempt', async () => {
    const calls: CapturedCall[] = [];
    const wrapped = withSolverFetch(
      challengeAndSolver({ body: fixture('solver-success.json') }, calls),
      { solverUrl: SOLVER_URL, needsSolver: true },
    );
    const res = await wrapped(TARGET_URL);
    expect(await res.text()).toContain('Abbott Elementary');
    // The declaration is the signal — the direct target is never touched.
    expect(calls.map((call) => call.url)).toEqual([`${SOLVER_URL}/v1`]);
  });
});

describe('solver failure mapping (#245)', () => {
  // Every case: the direct request hits the challenge shape, then the
  // solver fails in its own way — the solver code must replace the 403.

  it('maps a solver network failure to solver_unreachable', async () => {
    const wrapped = withSolverFetch(
      challengeAndSolver({ error: new Error('connect ECONNREFUSED') }),
      { solverUrl: SOLVER_URL, needsSolver: false },
    );
    await expectClientError(wrapped(TARGET_URL), 'solver_unreachable');
  });

  it('maps a solver timeout to solver_unreachable', async () => {
    const timeout = new Error('the operation timed out');
    timeout.name = 'TimeoutError';
    const wrapped = withSolverFetch(
      challengeAndSolver({ error: timeout }),
      { solverUrl: SOLVER_URL, needsSolver: false },
    );
    await expectClientError(wrapped(TARGET_URL), 'solver_unreachable');
  });

  it('maps a non-2xx solver endpoint to solver_unreachable', async () => {
    const wrapped = withSolverFetch(
      challengeAndSolver({ status: 502, body: '<html>bad gateway</html>' }),
      { solverUrl: SOLVER_URL, needsSolver: false },
    );
    await expectClientError(wrapped(TARGET_URL), 'solver_unreachable');
  });

  it('maps a solver status-error envelope to solver_error', async () => {
    const wrapped = withSolverFetch(
      challengeAndSolver({ body: fixture('solver-error.json') }),
      { solverUrl: SOLVER_URL, needsSolver: false },
    );
    await expectClientError(wrapped(TARGET_URL), 'solver_error');
  });

  it('maps an unparseable solver body to solver_error', async () => {
    const wrapped = withSolverFetch(
      challengeAndSolver({ body: '<html>not json</html>' }),
      { solverUrl: SOLVER_URL, needsSolver: false },
    );
    await expectClientError(wrapped(TARGET_URL), 'solver_error');
  });

  it('maps a missing solved body to solver_error', async () => {
    const wrapped = withSolverFetch(
      challengeAndSolver({
        body: JSON.stringify({ status: 'ok', message: '', solution: { status: 200 } }),
      }),
      { solverUrl: SOLVER_URL, needsSolver: false },
    );
    await expectClientError(wrapped(TARGET_URL), 'solver_error');
  });
});

describe('solver codes through the wire fetch (#245)', () => {
  it('fetchFeed passes solver codes through instead of remapping them', async () => {
    // #240's lesson at the wire level: an indexer unhealthy solely because
    // the solver is down says solver_unreachable — not access_denied.
    const wrapped = withSolverFetch(
      challengeAndSolver({ error: new Error('connect ECONNREFUSED') }),
      { solverUrl: SOLVER_URL, needsSolver: false },
    );
    await expectClientError(fetchFeed(TARGET_URL, wrapped, false), 'solver_unreachable');
  });

  it('maps the solved page status through the wire fetch', async () => {
    const wrapped = withSolverFetch(
      challengeAndSolver({
        body: JSON.stringify({
          status: 'ok',
          message: '',
          solution: { status: 404, response: '<html>not found</html>' },
        }),
      }),
      { solverUrl: SOLVER_URL, needsSolver: false },
    );
    // A 404 page stays a 404 — the wire code maps it like any other.
    await expectClientError(fetchFeed(TARGET_URL, wrapped, false), 'unexpected_status_404');
  });

  it('defaults a solved page without a usable status to 200', async () => {
    const wrapped = withSolverFetch(
      challengeAndSolver({
        body: JSON.stringify({ status: 'ok', solution: { response: '<html>ok</html>' } }),
      }),
      { solverUrl: SOLVER_URL, needsSolver: false },
    );
    expect(await fetchFeed(TARGET_URL, wrapped, false)).toBe('<html>ok</html>');
  });
});