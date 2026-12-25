import { describe, expect, it } from 'vitest';
import type { FetchResponse, HttpFetch } from '../media-servers/clients.js';
import { DownloadClientRpcError, type DownloadClientOptions } from './clients.js';
import { createQbittorrentClient, mapQbittorrentState } from './qbittorrent.js';

const BASE = 'http://qbittorrent.example.org:8080';
const HASH = '0123456789abcdef0123456789abcdef01234567';
const OTHER_HASH = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const MAGNET = `magnet:?xt=urn:btih:${HASH}&tr=http%3A%2F%2Ftracker.example.org%2Fannounce`;
const AUTHED = { username: 'mediarr', password: 's3cret' };

interface Call {
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

function response(
  status: number,
  init: { text?: string; json?: unknown; headers?: Record<string, string> } = {},
): FetchResponse {
  const lower = Object.fromEntries(
    Object.entries(init.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return {
    status,
    headers: { get: (name) => lower[name.toLowerCase()] ?? null },
    json: async () => init.json,
    text: async () => init.text ?? '',
  };
}

/** Scripted fetch: each entry is consumed by one request. */
function scriptedFetch(responses: FetchResponse[]): { fetchImpl: HttpFetch; calls: Call[] } {
  const calls: Call[] = [];
  let count = 0;
  const fetchImpl: HttpFetch = async (url, init) => {
    const next = responses.shift();
    if (!next) {
      throw new Error(`Unexpected extra API call #${count + 1}`);
    }
    count += 1;
    calls.push({ url, headers: init?.headers ?? {}, body: init?.body });
    return next;
  };
  return { fetchImpl, calls };
}

function loginOk(cookie = 'SID=abc123session'): FetchResponse {
  return response(200, {
    text: 'Ok.',
    headers: { 'Set-Cookie': `${cookie}; Path=/; HttpOnly; SameSite=Strict` },
  });
}

function versionOk(version = 'v5.0.2'): FetchResponse {
  return response(200, { text: version });
}

function options(
  fetchImpl: HttpFetch,
  overrides: Partial<DownloadClientOptions> = {},
): DownloadClientOptions {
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

describe('qBittorrent login', () => {
  it('exchanges credentials for the session cookie and echoes it back', async () => {
    const { fetchImpl, calls } = scriptedFetch([loginOk(), versionOk()]);
    const outcome = await createQbittorrentClient(options(fetchImpl, AUTHED)).probe();
    expect(outcome).toEqual({ ok: true, version: 'v5.0.2' });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(`${BASE}/api/v2/auth/login`);
    expect(calls[0]!.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(calls[0]!.body).toBe('username=mediarr&password=s3cret');
    // Every request carries the Origin the daemon checks against its Host.
    expect(calls[0]!.headers.Origin).toBe(BASE);
    expect(calls[0]!.headers.Cookie).toBeUndefined();
    expect(calls[1]!.url).toBe(`${BASE}/api/v2/app/version`);
    expect(calls[1]!.headers.Cookie).toBe('SID=abc123session');
    expect(calls[1]!.headers.Origin).toBe(BASE);
  });

  it('accepts the 5.2+ no-content login', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      response(204, { headers: { 'Set-Cookie': 'SID=x1; Path=/' } }),
      versionOk('v5.2.1'),
    ]);
    const outcome = await createQbittorrentClient(options(fetchImpl, AUTHED)).probe();
    expect(outcome).toEqual({ ok: true, version: 'v5.2.1' });
    expect(calls[1]!.headers.Cookie).toBe('SID=x1');
  });

  it('echoes a configurable cookie name back verbatim', async () => {
    const { fetchImpl, calls } = scriptedFetch([loginOk('QBT_SID_8080=zz9'), versionOk()]);
    await createQbittorrentClient(options(fetchImpl, AUTHED)).probe();
    expect(calls[1]!.headers.Cookie).toBe('QBT_SID_8080=zz9');
  });

  it.each([
    [
      'a proxy cookie before SID',
      ['proxy=p1; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Path=/', 'SID=abc; HttpOnly; Path=/'],
      'SID=abc',
    ],
    ['a proxy cookie after SID', ['SID=abc; Path=/', 'proxy=p1; Path=/'], 'SID=abc'],
    [
      'a proxy cookie before a port-named cookie',
      ['proxy=p1; Path=/', 'QBT_SID_8080=zz9; Path=/'],
      'QBT_SID_8080=zz9',
    ],
    [
      'a cookie whose name only contains SID',
      ['PHPSESSID=p1; Path=/', 'SID=abc; Path=/'],
      'SID=abc',
    ],
    ['no known session name', ['first=1; Path=/', 'second=2; Path=/'], 'first=1'],
  ])('picks the session cookie: %s (#387)', async (_case, setCookies, expected) => {
    const joined = response(200, {
      text: 'Ok.',
      headers: { 'Set-Cookie': setCookies.join(', ') },
    });
    const separate: FetchResponse = {
      ...joined,
      headers: { ...joined.headers, getSetCookie: () => setCookies },
    };
    for (const login of [joined, separate]) {
      const { fetchImpl, calls } = scriptedFetch([login, versionOk()]);
      await createQbittorrentClient(options(fetchImpl, AUTHED)).probe();
      expect(calls[1]!.headers.Cookie).toBe(expected);
    }
  });

  it('maps Fails., 401 and 403 logins to unauthorized without a second call', async () => {
    for (const bad of [response(200, { text: 'Fails.' }), response(401), response(403)]) {
      const { fetchImpl, calls } = scriptedFetch([bad]);
      const outcome = await createQbittorrentClient(options(fetchImpl, AUTHED)).probe();
      expect(outcome).toEqual({ ok: false, message: 'unauthorized' });
      expect(calls).toHaveLength(1);
    }
  });

  it('skips login without a credential pair and surfaces a challenged probe', async () => {
    const direct = scriptedFetch([versionOk()]);
    const outcome = await createQbittorrentClient(options(direct.fetchImpl)).probe();
    expect(outcome).toEqual({ ok: true, version: 'v5.0.2' });
    expect(direct.calls).toHaveLength(1);
    expect(direct.calls[0]!.url).toBe(`${BASE}/api/v2/app/version`);
    expect(direct.calls[0]!.headers.Cookie).toBeUndefined();

    const challenged = scriptedFetch([response(401)]);
    expect(await createQbittorrentClient(options(challenged.fetchImpl)).probe()).toEqual({
      ok: false,
      message: 'unauthorized',
    });
  });
});

describe('qBittorrent error mapping', () => {
  it('maps timeouts and unreachable daemons to static codes', async () => {
    const timeout: HttpFetch = async () => {
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    };
    expect(await createQbittorrentClient(options(timeout)).probe()).toEqual({
      ok: false,
      message: 'timeout',
    });
    const unreachable: HttpFetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    expect(await createQbittorrentClient(options(unreachable)).probe()).toEqual({
      ok: false,
      message: 'unreachable',
    });
  });

  it('maps non-2xx statuses and malformed bodies to static codes', async () => {
    const fiveHundred = scriptedFetch([loginOk(), response(500, { text: 'oops' })]);
    expect(
      await rpcCode(createQbittorrentClient(options(fiveHundred.fetchImpl, AUTHED)).listTorrents()),
    ).toBe('unexpected_status_500');

    const notArray = scriptedFetch([loginOk(), response(200, { json: { torrents: [] } })]);
    expect(
      await rpcCode(createQbittorrentClient(options(notArray.fetchImpl, AUTHED)).listTorrents()),
    ).toBe('unexpected_response');

    // Without credentials the first call is torrents/info itself.
    const brokenJson: HttpFetch = async () => ({
      status: 200,
      headers: { get: () => null },
      json: async () => {
        throw new Error('not json');
      },
      text: async () => '<html>',
    });
    expect(await rpcCode(createQbittorrentClient(options(brokenJson)).listTorrents())).toBe(
      'unexpected_response',
    );
  });
});

describe('qBittorrent add', () => {
  it('posts the multipart add form and parses the magnet hash', async () => {
    const { fetchImpl, calls } = scriptedFetch([loginOk(), response(200)]);
    const outcome = await createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({
      link: MAGNET,
      category: 'tv',
      path: '/downloads/tv',
      paused: true,
    });
    expect(outcome).toEqual({ id: HASH, name: null, duplicate: false });
    expect(calls[1]!.url).toBe(`${BASE}/api/v2/torrents/add`);
    const contentType = calls[1]!.headers['Content-Type'] ?? '';
    expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
    const boundary = contentType.slice('multipart/form-data; boundary='.length);
    const body = calls[1]!.body ?? '';
    expect(body).toContain(`name="urls"\r\n\r\n${MAGNET}\r\n`);
    expect(body).toContain('name="savepath"\r\n\r\n/downloads/tv\r\n');
    expect(body).toContain('name="category"\r\n\r\ntv\r\n');
    // 4.x reads `paused`, 5.x `stopped` — both go out (#284).
    expect(body).toContain('name="paused"\r\n\r\ntrue\r\n');
    expect(body).toContain('name="stopped"\r\n\r\ntrue\r\n');
    expect(body.endsWith(`--${boundary}--\r\n`)).toBe(true);
  });

  it('carries the seed limits as ratioLimit and inactiveSeedingTimeLimit fields (#29)', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      loginOk(),
      response(200, { text: '2.9.2' }),
      response(200),
    ]);
    await createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({
      link: MAGNET,
      seedRatioLimit: 2.5,
      seedLimitMinutes: 300,
    });
    // The add endpoint takes both fields directly, in minutes —
    // Mediarr's stored unit. The idle-seeding limit is
    // `inactiveSeedingTimeLimit`; `seedingTimeLimit` would cap the
    // TOTAL seeding time (#284).
    expect(calls[1]!.url).toBe(`${BASE}/api/v2/app/webapiVersion`);
    const body = calls[2]!.body ?? '';
    expect(body).toContain('name="ratioLimit"\r\n\r\n2.5\r\n');
    expect(body).toContain('name="inactiveSeedingTimeLimit"\r\n\r\n300\r\n');
    expect(body).not.toContain('name="seedingTimeLimit"');
  });

  it('caps the total seeding time before 4.6, which has no idle limit (#284)', async () => {
    // 4.5.5 speaks 2.8.19 and ignores the idle field it doesn't know.
    const { fetchImpl, calls } = scriptedFetch([
      loginOk(),
      response(200, { text: '2.8.19' }),
      response(200, { text: 'Ok.' }),
    ]);
    await createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({
      link: MAGNET,
      seedLimitMinutes: 300,
    });
    const body = calls[2]!.body ?? '';
    expect(body).toContain('name="seedingTimeLimit"\r\n\r\n300\r\n');
    expect(body).not.toContain('name="inactiveSeedingTimeLimit"');
  });

  it('sends the idle limit to newer daemons and to ones that name no version (#284)', async () => {
    for (const version of [
      response(200, { text: '2.11.2' }),
      response(200, { text: '3.0' }),
      response(200, { text: '<html>' }),
      response(404),
    ]) {
      const { fetchImpl, calls } = scriptedFetch([loginOk(), version, response(200)]);
      await createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({
        link: MAGNET,
        seedLimitMinutes: 300,
      });
      expect(calls[2]!.body).toContain('name="inactiveSeedingTimeLimit"\r\n\r\n300\r\n');
    }
  });

  it('omits the seed-limit fields when no limits are set', async () => {
    const { fetchImpl, calls } = scriptedFetch([loginOk(), response(200)]);
    await createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({ link: MAGNET });
    const body = calls[1]!.body ?? '';
    expect(body).not.toContain('name="ratioLimit"');
    expect(body).not.toContain('name="inactiveSeedingTimeLimit"');
  });

  it('omits optional fields and reports duplicates on 409', async () => {
    const { fetchImpl, calls } = scriptedFetch([loginOk(), response(409)]);
    const outcome = await createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({
      link: 'http://indexer.example.org/file.torrent',
    });
    expect(outcome).toEqual({ id: null, name: null, duplicate: true });
    const body = calls[1]!.body ?? '';
    expect(body).toContain('name="urls"');
    expect(body).not.toContain('name="savepath"');
    expect(body).not.toContain('name="category"');
    expect(body).not.toContain('name="paused"');
    expect(body).not.toContain('name="stopped"');
  });

  it('accepts the 5.2+ 202 add and lowercases upper-case magnet hashes', async () => {
    const { fetchImpl } = scriptedFetch([loginOk(), response(202)]);
    const outcome = await createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({
      link: `magnet:?xt=urn:btih:${HASH.toUpperCase()}`,
    });
    expect(outcome).toEqual({ id: HASH, name: null, duplicate: false });
  });

  it('maps 415 to invalid_torrent_file', async () => {
    const { fetchImpl } = scriptedFetch([loginOk(), response(415)]);
    expect(
      await rpcCode(
        createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({
          link: 'http://indexer.example.org/bad.torrent',
        }),
      ),
    ).toBe('invalid_torrent_file');
  });

  it('reads a pre-5.2 "Fails." add as a duplicate when the magnet is carried (#284)', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      loginOk(),
      response(200, { text: 'Fails.' }),
      response(200, {
        json: [
          // Hybrid torrents list under the v2 hash; the magnet names v1.
          {
            hash: OTHER_HASH,
            infohash_v1: HASH,
            name: 'Hybrid.Release',
            state: 'downloading',
            progress: 0.4,
          },
        ],
      }),
    ]);
    const outcome = await createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({
      link: MAGNET,
    });
    expect(outcome).toEqual({ id: HASH, name: null, duplicate: true });
    expect(calls[2]!.url).toBe(`${BASE}/api/v2/torrents/info`);
  });

  it('throws add_rejected when a pre-5.2 "Fails." add carried nothing (#284)', async () => {
    const { fetchImpl } = scriptedFetch([
      loginOk(),
      response(200, { text: 'Fails.' }),
      response(200, { json: [] }),
    ]);
    expect(
      await rpcCode(
        createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({ link: MAGNET }),
      ),
    ).toBe('add_rejected');
  });

  it('recognizes a carried torrent by a base32 or v2-only magnet (#284)', async () => {
    // The base32 form of HASH.
    const base32 = 'AERUKZ4JVPG66AJDIVTYTK6N54ASGRLH';
    const v2 = 'ab'.repeat(32);
    for (const [xt, id] of [
      [`urn:btih:${base32}`, HASH],
      [`urn:btih:${base32.toLowerCase()}`, HASH],
      // qBittorrent files a v2 torrent under the truncated hash.
      [`urn:btmh:1220${v2}`, v2.slice(0, 40)],
    ] as const) {
      const { fetchImpl } = scriptedFetch([
        loginOk(),
        response(200, { text: 'Fails.' }),
        response(200, {
          json: [{ hash: id, name: 'Release', state: 'stalledUP', progress: 1 }],
        }),
      ]);
      const outcome = await createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({
        link: `magnet:?dn=Release&xt=${xt}`,
      });
      expect(outcome, xt).toEqual({ id, name: null, duplicate: true });
    }
  });

  it('matches a hybrid magnet by either of its hashes (#284)', async () => {
    const v2 = 'cd'.repeat(32);
    const { fetchImpl } = scriptedFetch([
      loginOk(),
      response(200, { text: 'Fails.' }),
      // A daemon that lists no infohash_v1: only the v2 hash can match.
      response(200, {
        json: [{ hash: v2.slice(0, 40), name: 'Hybrid', state: 'stalledUP', progress: 1 }],
      }),
    ]);
    const outcome = await createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({
      link: `magnet:?xt.1=urn:btmh:1220${v2}&xt.2=urn:btih:${HASH}`,
    });
    expect(outcome).toEqual({ id: HASH, name: null, duplicate: true });
  });

  it('takes a 200 whose body breaks off as accepted (#284)', async () => {
    const broken: FetchResponse = {
      ...response(200),
      text: async () => {
        throw new TypeError('terminated');
      },
    };
    const { fetchImpl } = scriptedFetch([loginOk(), broken]);
    const outcome = await createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({
      link: MAGNET,
    });
    expect(outcome).toEqual({ id: HASH, name: null, duplicate: false });
  });

  it('throws add_rejected for a refused URL add, which carries no hash to verify (#284)', async () => {
    const { fetchImpl, calls } = scriptedFetch([loginOk(), response(200, { text: 'Fails.' })]);
    expect(
      await rpcCode(
        createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({
          link: 'http://indexer.example.org/file.torrent',
        }),
      ),
    ).toBe('add_rejected');
    expect(calls).toHaveLength(2);
  });

  it('treats the 5.2+ JSON add body as success, not a verdict (#284)', async () => {
    const { fetchImpl } = scriptedFetch([
      loginOk(),
      response(200, {
        text: `{"success_count":1,"pending_count":0,"failure_count":0,"added_torrent_ids":["${HASH}"]}`,
      }),
    ]);
    const outcome = await createQbittorrentClient(options(fetchImpl, AUTHED)).addTorrent({
      link: MAGNET,
    });
    expect(outcome).toEqual({ id: HASH, name: null, duplicate: false });
  });
});

describe('qBittorrent list', () => {
  it('reports the v1 hash only when the torrent is listed under another id', async () => {
    const entry = { state: 'downloading', progress: 0 };
    const { fetchImpl } = scriptedFetch([
      loginOk(),
      response(200, {
        json: [
          { ...entry, hash: HASH, infohash_v1: OTHER_HASH, name: 'Hybrid' },
          { ...entry, hash: HASH, infohash_v1: HASH, name: 'V1 only' },
          { ...entry, hash: HASH, infohash_v1: '', name: 'V2 only' },
        ],
      }),
    ]);
    const torrents = await createQbittorrentClient(options(fetchImpl, AUTHED)).listTorrents();
    expect(torrents.map((torrent) => torrent.infoHashV1)).toEqual([
      OTHER_HASH,
      undefined,
      undefined,
    ]);
  });

  it('maps info entries onto the normalized torrent shape', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      loginOk(),
      response(200, {
        json: [
          {
            hash: HASH,
            name: 'Seeding.Release',
            state: 'uploading',
            progress: 1,
            save_path: '/downloads/seeds',
            category: 'movies',
            added_on: 1765000000,
            completion_on: 1765003600,
          },
          {
            hash: OTHER_HASH,
            name: 'Downloading.Release',
            state: 'downloading',
            progress: 0.525,
            save_path: '/downloads/tv',
            category: '',
            added_on: 1765000100,
            completion_on: 0,
          },
        ],
      }),
    ]);
    const torrents = await createQbittorrentClient(options(fetchImpl, AUTHED)).listTorrents();
    expect(calls[1]!.url).toBe(`${BASE}/api/v2/torrents/info`);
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
        id: OTHER_HASH,
        name: 'Downloading.Release',
        status: 'downloading',
        progress: 0.525,
        downloadPath: '/downloads/tv',
        category: null,
        addedAt: new Date(1765000100 * 1000).toISOString(),
        completedAt: null,
      },
    ]);
  });

  it('clamps out-of-range progress', async () => {
    const { fetchImpl } = scriptedFetch([
      loginOk(),
      response(200, {
        json: [
          { hash: HASH, name: 'Over', state: 'downloading', progress: 1.5 },
          { hash: OTHER_HASH, name: 'Under', state: 'downloading', progress: -0.2 },
        ],
      }),
    ]);
    const torrents = await createQbittorrentClient(options(fetchImpl, AUTHED)).listTorrents();
    expect(torrents.map((torrent) => torrent.progress)).toEqual([1, 0]);
  });

  it('fails the list when an entry lacks the core fields', async () => {
    const { fetchImpl } = scriptedFetch([
      loginOk(),
      response(200, { json: [{ name: 'no-hash' }] }),
    ]);
    expect(
      await rpcCode(createQbittorrentClient(options(fetchImpl, AUTHED)).listTorrents()),
    ).toBe('unexpected_response');
  });
});

describe('mapQbittorrentState', () => {
  it('maps every documented state onto the normalized set', () => {
    expect(mapQbittorrentState('downloading')).toBe('downloading');
    expect(mapQbittorrentState('metaDL')).toBe('downloading');
    expect(mapQbittorrentState('forcedMetaDL')).toBe('downloading');
    expect(mapQbittorrentState('forcedDL')).toBe('downloading');
    expect(mapQbittorrentState('stalledDL')).toBe('downloading');
    expect(mapQbittorrentState('allocating')).toBe('downloading');
    expect(mapQbittorrentState('uploading')).toBe('seeding');
    expect(mapQbittorrentState('forcedUP')).toBe('seeding');
    expect(mapQbittorrentState('stalledUP')).toBe('seeding');
    expect(mapQbittorrentState('pausedUP')).toBe('paused');
    expect(mapQbittorrentState('pausedDL')).toBe('paused');
    // 5.0 renamed the paused states to the stopped ones (#284).
    expect(mapQbittorrentState('stoppedUP')).toBe('paused');
    expect(mapQbittorrentState('stoppedDL')).toBe('paused');
    expect(mapQbittorrentState('queuedUP')).toBe('queued');
    expect(mapQbittorrentState('queuedDL')).toBe('queued');
    expect(mapQbittorrentState('moving')).toBe('queued');
    expect(mapQbittorrentState('checkingUP')).toBe('verifying');
    expect(mapQbittorrentState('checkingDL')).toBe('verifying');
    expect(mapQbittorrentState('checkingResumeData')).toBe('verifying');
    expect(mapQbittorrentState('error')).toBe('error');
    expect(mapQbittorrentState('missingFiles')).toBe('error');
    // 'unknown' — and anything unnameable — surfaces as an error.
    expect(mapQbittorrentState('unknown')).toBe('error');
    expect(mapQbittorrentState(undefined)).toBe('error');
    expect(mapQbittorrentState(42)).toBe('error');
  });
});

describe('qBittorrent pause/resume/remove', () => {
  it('posts pipe-joined hashes to stop, start and delete', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      loginOk(),
      response(200),
      response(200),
      response(200),
    ]);
    const client = createQbittorrentClient(options(fetchImpl, AUTHED));
    await client.pause([HASH, OTHER_HASH]);
    await client.resume([HASH]);
    await client.remove([HASH]);
    expect(calls.slice(1).map((call) => call.url)).toEqual([
      `${BASE}/api/v2/torrents/stop`,
      `${BASE}/api/v2/torrents/start`,
      `${BASE}/api/v2/torrents/delete`,
    ]);
    expect(new URLSearchParams(calls[1]!.body ?? '').get('hashes')).toBe(`${HASH}|${OTHER_HASH}`);
    expect(new URLSearchParams(calls[2]!.body ?? '').get('hashes')).toBe(HASH);
    // No deleteFiles: the import pipeline (#32) moves data out first.
    expect(new URLSearchParams(calls[3]!.body ?? '').get('deleteFiles')).toBeNull();
    for (const call of calls.slice(1)) {
      expect(call.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    }
  });

  it('falls back to pause/resume when the daemon 404s stop/start (4.x) (#284)', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      loginOk(),
      response(404),
      response(200),
      response(404),
      response(200),
    ]);
    const client = createQbittorrentClient(options(fetchImpl, AUTHED));
    await client.pause([HASH]);
    await client.resume([HASH]);
    expect(calls.slice(1).map((call) => call.url)).toEqual([
      `${BASE}/api/v2/torrents/stop`,
      `${BASE}/api/v2/torrents/pause`,
      `${BASE}/api/v2/torrents/start`,
      `${BASE}/api/v2/torrents/resume`,
    ]);
    expect(new URLSearchParams(calls[2]!.body ?? '').get('hashes')).toBe(HASH);
    expect(new URLSearchParams(calls[4]!.body ?? '').get('hashes')).toBe(HASH);
  });

  it('does not fall back on a non-404 failure (#284)', async () => {
    const { fetchImpl, calls } = scriptedFetch([loginOk(), response(500)]);
    expect(
      await rpcCode(createQbittorrentClient(options(fetchImpl, AUTHED)).pause([HASH])),
    ).toBe('unexpected_status_500');
    expect(calls).toHaveLength(2);
  });
});

describe('qBittorrent URL resolution', () => {
  it('resolves the API under the base, trailing slashes normalized', async () => {
    const { fetchImpl, calls } = scriptedFetch([versionOk()]);
    await createQbittorrentClient(options(fetchImpl, { url: `${BASE}//` })).probe();
    expect(calls[0]!.url).toBe(`${BASE}/api/v2/app/version`);
  });

  it('keeps a proxy path prefix and sends the bare origin', async () => {
    const { fetchImpl, calls } = scriptedFetch([versionOk()]);
    await createQbittorrentClient(
      options(fetchImpl, { url: 'https://proxy.example.org/qbt' }),
    ).probe();
    expect(calls[0]!.url).toBe('https://proxy.example.org/qbt/api/v2/app/version');
    expect(calls[0]!.headers.Origin).toBe('https://proxy.example.org');
  });
});

describe('qBittorrent file list', () => {
  it('reports each file, finished only when selected and fully written', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      loginOk(),
      response(200, {
        json: [
          { index: 0, name: 'Release/a.mkv', size: 100, progress: 1, priority: 1 },
          { index: 1, name: 'Release/b.mkv', size: 200, progress: 0.99, priority: 1 },
          { index: 2, name: 'Release/c.mkv', size: 300, progress: 1, priority: 0 },
        ],
      }),
    ]);
    const files = await createQbittorrentClient(options(fetchImpl, AUTHED)).listFiles(HASH);
    expect(calls[1]!.url).toBe(`${BASE}/api/v2/torrents/files?hash=${HASH}`);
    expect(files).toEqual([
      { name: 'Release/a.mkv', size: 100, complete: true },
      { name: 'Release/b.mkv', size: 200, complete: false },
      { name: 'Release/c.mkv', size: 300, complete: false },
    ]);
  });

  it('fails rather than reporting no files for a removed torrent or a malformed answer', async () => {
    for (const [answer, code] of [
      [response(404), 'unexpected_status_404'],
      [response(200, { json: {} }), 'unexpected_response'],
      [response(200, { json: [{ size: 1 }] }), 'unexpected_response'],
    ] as const) {
      const { fetchImpl } = scriptedFetch([loginOk(), answer]);
      expect(
        await rpcCode(createQbittorrentClient(options(fetchImpl, AUTHED)).listFiles(HASH)),
      ).toBe(code);
    }
  });
});
