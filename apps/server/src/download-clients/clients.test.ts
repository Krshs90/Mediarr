import { describe, expect, it } from 'vitest';
import type { FetchResponse, HttpFetch } from '../media-servers/clients.js';
import {
  createTransmissionClient,
  DownloadClientRpcError,
  mapTransmissionStatus,
  type DownloadClientOptions,
} from './clients.js';

const BASE = 'http://transmission.example.org:9091';
const HASH = '0123456789abcdef0123456789abcdef01234567';

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): FetchResponse {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return {
    status,
    headers: { get: (name) => lower[name.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

interface Call {
  url: string;
  headers: Record<string, string>;
  body: { method?: string; arguments?: Record<string, unknown> };
}

/**
 * Scripted fetch: each entry is consumed by one request. '409' entries
 * answer with the session-id challenge; success entries wrap the RPC result.
 */
function scriptedFetch(
  responses: Array<{ status: number; body?: unknown; headers?: Record<string, string> }>,
): { fetchImpl: HttpFetch; calls: Call[] } {
  const calls: Call[] = [];
  let count = 0;
  const fetchImpl: HttpFetch = async (url, init) => {
    const response = responses.shift();
    if (!response) {
      throw new Error(`Unexpected extra RPC call #${count + 1}`);
    }
    count += 1;
    calls.push({
      url,
      headers: init?.headers ?? {},
      body: JSON.parse(String(init?.body)) as Call['body'],
    });
    if (response.status === 409) {
      return jsonResponse(409, '', { 'X-Transmission-Session-Id': 'session-abc' });
    }
    return jsonResponse(response.status, response.body ?? { result: 'success', arguments: {} });
  };
  return { fetchImpl, calls };
}

function options(fetchImpl: HttpFetch, overrides: Partial<DownloadClientOptions> = {}): DownloadClientOptions {
  return { url: BASE, username: null, password: null, fetchImpl, ...overrides };
}

async function rpcCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'no-error';
  } catch (error) {
    if (error instanceof DownloadClientRpcError) {
      return error.code;
    }
    throw error;
  }
}

describe('Transmission session flow', () => {
  it('answers the 409 challenge with the session id and resends once', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 409 },
      { status: 200, body: { result: 'success', arguments: { version: '4.0.6' } } },
    ]);
    const outcome = await createTransmissionClient(options(fetchImpl)).probe();
    expect(outcome).toEqual({ ok: true, version: '4.0.6' });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.headers['X-Transmission-Session-Id']).toBeUndefined();
    expect(calls[1]!.headers['X-Transmission-Session-Id']).toBe('session-abc');
    // The resent request repeats the original method and arguments.
    expect(calls[1]!.body).toEqual(calls[0]!.body);
    expect(calls[1]!.url).toBe(`${BASE}/transmission/rpc`);
  });

  it('fails when the challenge repeats without progress', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 409 }, { status: 409 }]);
    const code = await rpcCode(
      createTransmissionClient(options(fetchImpl)).listTorrents(),
    );
    expect(code).toBe('unexpected_status_409');
  });

  it('reuses the stored session id across calls', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 409 },
      { status: 200, body: { result: 'success', arguments: { version: '4.0.6' } } },
      { status: 200, body: { result: 'success', arguments: { torrents: [] } } },
    ]);
    const client = createTransmissionClient(options(fetchImpl));
    await client.probe();
    await client.listTorrents();
    expect(calls).toHaveLength(3);
    expect(calls[2]!.headers['X-Transmission-Session-Id']).toBe('session-abc');
  });
});

describe('Transmission authentication', () => {
  it('sends basic auth when credentials are configured', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200, body: { result: 'success', arguments: { version: '4.0.6' } } },
    ]);
    await createTransmissionClient(
      options(fetchImpl, { username: 'mediarr', password: 's3cret' }),
    ).probe();
    const expected = `Basic ${Buffer.from('mediarr:s3cret').toString('base64')}`;
    expect(calls[0]!.headers.Authorization).toBe(expected);
  });

  it('omits the auth header without a credential pair', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200, body: { result: 'success', arguments: {} } },
    ]);
    await createTransmissionClient(options(fetchImpl)).probe();
    expect(calls[0]!.headers.Authorization).toBeUndefined();
  });

  it('maps 401 and 403 to unauthorized', async () => {
    for (const status of [401, 403]) {
      const { fetchImpl } = scriptedFetch([{ status }]);
      const outcome = await createTransmissionClient(options(fetchImpl)).probe();
      expect(outcome).toEqual({ ok: false, message: 'unauthorized' });
    }
  });
});

describe('Transmission RPC error mapping', () => {
  it('maps timeouts and unreachable daemons to static codes', async () => {
    const timeout: HttpFetch = async () => {
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    };
    expect(await createTransmissionClient(options(timeout)).probe()).toEqual({
      ok: false,
      message: 'timeout',
    });
    const unreachable: HttpFetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    expect(await createTransmissionClient(options(unreachable)).probe()).toEqual({
      ok: false,
      message: 'unreachable',
    });
  });

  it('maps non-2xx statuses and JSON-RPC failures to static codes', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 500 }]);
    expect(
      await rpcCode(createTransmissionClient(options(fetchImpl)).listTorrents()),
    ).toBe('unexpected_status_500');

    const rpcFail: HttpFetch = async () =>
      jsonResponse(200, { result: 'access_denied', arguments: {} });
    expect(await rpcCode(createTransmissionClient(options(rpcFail)).listTorrents())).toBe(
      'rpc_error',
    );

    const badJson: HttpFetch = async () => ({
      status: 200,
      headers: { get: () => null },
      json: async () => {
        throw new Error('not json');
      },
      text: async () => '<html>',
    });
    expect(await rpcCode(createTransmissionClient(options(badJson)).listTorrents())).toBe(
      'rpc_error',
    );
  });
});

describe('Transmission torrent operations', () => {
  it('adds by filename with labels, download-dir and paused', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      {
        status: 200,
        body: {
          result: 'success',
          arguments: { 'torrent-added': { id: 7, name: 'Some.Release', hashString: HASH } },
        },
      },
    ]);
    const outcome = await createTransmissionClient(options(fetchImpl)).addTorrent({
      link: `magnet:?xt=urn:btih:${HASH}`,
      category: 'tv',
      path: '/downloads/tv',
      paused: true,
    });
    expect(outcome).toEqual({ id: HASH, name: 'Some.Release', duplicate: false });
    expect(calls[0]!.body.method).toBe('torrent-add');
    expect(calls[0]!.body.arguments).toEqual({
      filename: `magnet:?xt=urn:btih:${HASH}`,
      labels: ['tv'],
      'download-dir': '/downloads/tv',
      paused: true,
    });
  });

  it('reports duplicates without failing', async () => {
    const { fetchImpl } = scriptedFetch([
      {
        status: 200,
        body: {
          result: 'success',
          arguments: { 'torrent-duplicate': { id: 7, name: 'Some.Release', hashString: HASH } },
        },
      },
    ]);
    const outcome = await createTransmissionClient(options(fetchImpl)).addTorrent({
      link: `magnet:?xt=urn:btih:${HASH}`,
    });
    expect(outcome).toEqual({ id: HASH, name: 'Some.Release', duplicate: true });
  });

  it('fails an add whose response carries neither torrent-added nor torrent-duplicate', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 200, body: { result: 'success', arguments: {} } },
    ]);
    expect(
      await rpcCode(
        createTransmissionClient(options(fetchImpl)).addTorrent({ link: 'magnet:?xt=urn:btih:x' }),
      ),
    ).toBe('unexpected_response');
  });

  it('lists torrents with normalized fields', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      {
        status: 200,
        body: {
          result: 'success',
          arguments: {
            torrents: [
              {
                hashString: HASH,
                name: 'Seeding.Release',
                status: 6,
                error: 0,
                percentDone: 1,
                downloadDir: '/downloads/seeds',
                labels: ['movies', ''],
                addedDate: 1765000000,
                doneDate: 1765003600,
              },
              {
                hashString: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                name: 'Downloading.Release',
                status: 4,
                percentDone: 0.525,
                labels: [],
                addedDate: 1765000100,
                doneDate: 0,
              },
            ],
          },
        },
      },
    ]);
    const torrents = await createTransmissionClient(options(fetchImpl)).listTorrents();
    expect(calls[0]!.body.arguments).toEqual({ fields: expect.any(Array) });
    expect(torrents).toEqual([
      {
        id: HASH,
        name: 'Seeding.Release',
        status: 'seeding',
        progress: 1,
        downloadPath: '/downloads/seeds',
        category: 'movies',
        addedAt: new Date(1765000000 * 1000).toISOString(),
        completedAt: new Date(1765003600 * 1000).toISOString(),
      },
      {
        id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        name: 'Downloading.Release',
        status: 'downloading',
        progress: 0.525,
        downloadPath: null,
        category: null,
        addedAt: new Date(1765000100 * 1000).toISOString(),
        completedAt: null,
      },
    ]);
  });

  it('clamps out-of-range progress and maps error states', async () => {
    const { fetchImpl } = scriptedFetch([
      {
        status: 200,
        body: {
          result: 'success',
          arguments: {
            torrents: [
              { hashString: HASH, name: 'Over', status: 4, percentDone: 1.5 },
              { hashString: 'b'.repeat(40), name: 'Broke', status: 4, error: 6 },
              { hashString: 'c'.repeat(40), name: 'Weird', status: 9 },
            ],
          },
        },
      },
    ]);
    const torrents = await createTransmissionClient(options(fetchImpl)).listTorrents();
    expect(torrents.map((torrent) => torrent.status)).toEqual(['downloading', 'error', 'error']);
    expect(torrents[0]!.progress).toBe(1);
  });

  it('never reports full progress while bytes are still missing', async () => {
    // Transmission 4.0.x serializes percentDone with four decimals, so
    // 0.99996 arrives as 1.0000 — leftUntilDone tells the two apart.
    const { fetchImpl, calls } = scriptedFetch([
      {
        status: 200,
        body: {
          result: 'success',
          arguments: {
            torrents: [
              { hashString: HASH, name: 'Almost', status: 4, percentDone: 1, leftUntilDone: 2_000_000 },
              { hashString: 'b'.repeat(40), name: 'Done', status: 0, percentDone: 1, leftUntilDone: 0 },
              // A magnet without metadata: nothing left, but nothing done either.
              { hashString: 'c'.repeat(40), name: 'Magnet', status: 4, percentDone: 0, leftUntilDone: 0 },
            ],
          },
        },
      },
    ]);
    const torrents = await createTransmissionClient(options(fetchImpl)).listTorrents();
    expect(calls[0]!.body.arguments).toEqual({
      fields: expect.arrayContaining(['percentDone', 'leftUntilDone']),
    });
    expect(torrents.map((torrent) => torrent.progress)).toEqual([0.9999, 1, 0]);
  });

  it('fails the list when an entry lacks the core fields', async () => {
    const { fetchImpl } = scriptedFetch([
      { status: 200, body: { result: 'success', arguments: { torrents: [{ name: 'no-hash' }] } } },
    ]);
    expect(
      await rpcCode(createTransmissionClient(options(fetchImpl)).listTorrents()),
    ).toBe('unexpected_response');
  });

  it('pauses, resumes and removes by id without deleting data', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200 },
      { status: 200 },
      { status: 200 },
    ]);
    const client = createTransmissionClient(options(fetchImpl));
    await client.pause([HASH]);
    await client.resume([HASH]);
    await client.remove([HASH]);
    expect(calls.map((call) => call.body.method)).toEqual([
      'torrent-stop',
      'torrent-start',
      'torrent-remove',
    ]);
    expect(calls.map((call) => call.body.arguments?.ids)).toEqual([[HASH], [HASH], [HASH]]);
    expect(calls[2]!.body.arguments?.['delete-local-data']).toBeUndefined();
  });
});

describe('mapTransmissionStatus', () => {
  it('maps the numeric Transmission statuses onto the normalized set', () => {
    expect(mapTransmissionStatus(0, 0)).toBe('paused');
    expect(mapTransmissionStatus(1, 0)).toBe('queued');
    expect(mapTransmissionStatus(2, 0)).toBe('verifying');
    expect(mapTransmissionStatus(3, 0)).toBe('queued');
    expect(mapTransmissionStatus(4, 0)).toBe('downloading');
    expect(mapTransmissionStatus(5, 0)).toBe('queued');
    expect(mapTransmissionStatus(6, 0)).toBe('seeding');
    // Unknown numbers and a nonzero error flag surface as errors.
    expect(mapTransmissionStatus(9, 0)).toBe('error');
    expect(mapTransmissionStatus(undefined, 0)).toBe('error');
    expect(mapTransmissionStatus(6, 1)).toBe('error');
  });
});

describe('Transmission URL resolution', () => {
  it('resolves the RPC endpoint under the base, trailing slashes normalized', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200, body: { result: 'success', arguments: {} } },
    ]);
    await createTransmissionClient(options(fetchImpl, { url: `${BASE}//` })).probe();
    expect(calls[0]!.url).toBe(`${BASE}/transmission/rpc`);

    const proxied = scriptedFetch([{ status: 200, body: { result: 'success', arguments: {} } }]);
    await createTransmissionClient(
      options(proxied.fetchImpl, { url: 'https://proxy.example.org/transmission' }),
    ).probe();
    expect(proxied.calls[0]!.url).toBe('https://proxy.example.org/transmission/transmission/rpc');
  });
});

describe('Transmission file list', () => {
  function answer(torrents: unknown[]) {
    return scriptedFetch([{ status: 200, body: { result: 'success', arguments: { torrents } } }]);
  }

  it('reports each file, finished only when wanted and fully written', async () => {
    const { fetchImpl, calls } = answer([
      {
        hashString: HASH,
        files: [
          { name: 'Release/a.mkv', length: 100, bytesCompleted: 100 },
          { name: 'Release/b.mkv', length: 200, bytesCompleted: 199 },
          { name: 'Release/c.mkv', length: 300, bytesCompleted: 300 },
        ],
        fileStats: [{ wanted: true }, { wanted: true }, { wanted: false }],
      },
    ]);
    const files = await createTransmissionClient(options(fetchImpl)).listFiles(HASH);
    expect(calls[0]!.body.arguments).toEqual({
      ids: [HASH],
      fields: ['hashString', 'files', 'fileStats'],
    });
    expect(files).toEqual([
      { name: 'Release/a.mkv', size: 100, complete: true },
      { name: 'Release/b.mkv', size: 200, complete: false },
      { name: 'Release/c.mkv', size: 300, complete: false },
    ]);
  });

  it('fails rather than reporting no files for a removed torrent or a malformed answer', async () => {
    for (const torrents of [[], [{ hashString: HASH }], [{ files: [{ length: 1 }] }]]) {
      const { fetchImpl } = answer(torrents);
      expect(await rpcCode(createTransmissionClient(options(fetchImpl)).listFiles(HASH))).toBe(
        'unexpected_response',
      );
    }
  });
});
