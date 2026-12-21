import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { IndexerRelease } from '@mediarr/shared';
import type { HttpFetch } from '../media-servers/clients.js';
import {
  IndexerClientError,
  searchNewznab,
  searchTorznab,
  type IndexerSearchRequest,
} from './clients.js';

const BASE_REQUEST: IndexerSearchRequest = {
  baseUrl: 'https://fixture.indexer',
  apiKey: 'fixture-api-key',
  categories: [5070, 5060],
  query: 'Abbott Elementary S01E02',
};

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');
}

interface FakeReply {
  status?: number;
  body?: string;
  error?: Error;
}

function fakeFetch(reply: FakeReply, captured?: string[]): HttpFetch {
  return async (url) => {
    captured?.push(url);
    if (reply.error !== undefined) {
      throw reply.error;
    }
    const status = reply.status ?? 200;
    const body = reply.body ?? '';
    return {
      status,
      headers: { get: () => null },
      json: async () => ({}),
      text: async () => body,
    };
  };
}

/** Asserts the client rejects with an IndexerClientError carrying `code`. */
async function expectClientError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(IndexerClientError);
    expect((error as IndexerClientError).code).toBe(code);
    return;
  }
  throw new Error(`Expected the client to reject with ${code}`);
}

describe('torznab client (issue #77)', () => {
  it('parses a recorded feed into normalized releases', async () => {
    const releases = await searchTorznab(
      BASE_REQUEST,
      fakeFetch({ body: fixture('torznab-search.xml') }),
    );
    expect(releases).toEqual([
      {
        title: 'Abbott Elementary S01E02 1080p WEB-DD P5 10bit H264-iND',
        size: 356517240,
        seeders: 23,
        leechers: null,
        downloadUrl: 'http://127.0.0.1:9117/dl/torrent?file=abbott.s01e02.torrent',
        guid: 'abc123def456',
        category: 5070,
      },
      {
        title: 'Abbott Elementary S01E02 720p WEB-DL AAC2.0 H264-KOGi',
        size: 182536110,
        seeders: 7,
        leechers: 2,
        downloadUrl: 'http://127.0.0.1:9117/dl/torrent?file=abbott.s01e02.720p.torrent',
        guid: '789012def345',
        category: null,
      },
      {
        // Magnet-only: the magnetUrl attribute is the grabbable link, and
        // the case variant (magnetUrl vs magneturl) must still resolve.
        title: 'Magnet-only release',
        size: null,
        seeders: 1,
        leechers: null,
        downloadUrl: 'magnet:?xt=urn:btih:deadbeef',
        guid: 'magnet001',
        category: null,
      },
    ] satisfies IndexerRelease[]);
  });

  it('answers an empty feed with no results', async () => {
    const releases = await searchTorznab(
      BASE_REQUEST,
      fakeFetch({ body: fixture('torznab-empty.xml') }),
    );
    expect(releases).toEqual([]);
  });

  it('caps results at the requested limit', async () => {
    const captured: string[] = [];
    const releases = await searchTorznab(
      { ...BASE_REQUEST, limit: 2 },
      fakeFetch({ body: fixture('torznab-search.xml') }, captured),
    );
    expect(releases).toHaveLength(2);
    const [url] = captured;
    if (!url) throw new Error('expected the client to fetch');
    expect(new URL(url).searchParams.get('limit')).toBe('2');
  });

  it('builds the api?t=search request url', async () => {
    const captured: string[] = [];
    await searchTorznab(
      BASE_REQUEST,
      fakeFetch({ body: fixture('torznab-empty.xml') }, captured),
    );
    const [raw] = captured;
    if (!raw) throw new Error('expected the client to fetch');
    const url = new URL(raw);
    expect(`${url.origin}${url.pathname}`).toBe('https://fixture.indexer/api');
    expect(url.searchParams.get('t')).toBe('search');
    expect(url.searchParams.get('q')).toBe('Abbott Elementary S01E02');
    expect(url.searchParams.get('cat')).toBe('5070,5060');
    expect(url.searchParams.get('apikey')).toBe('fixture-api-key');
    expect(url.searchParams.get('extended')).toBe('1');
  });

  it('omits the apikey parameter for a public indexer', async () => {
    const captured: string[] = [];
    await searchTorznab(
      { ...BASE_REQUEST, apiKey: undefined },
      fakeFetch({ body: fixture('torznab-empty.xml') }, captured),
    );
    const [raw] = captured;
    if (!raw) throw new Error('expected the client to fetch');
    // Public indexers authenticate nothing (#238): the request carries no
    // apikey parameter at all.
    expect(new URL(raw).searchParams.has('apikey')).toBe(false);
  });

  it('does not double the /api path on Jackett-style bases', async () => {
    const captured: string[] = [];
    await searchTorznab(
      { ...BASE_REQUEST, baseUrl: 'http://127.0.0.1:9117/api' },
      fakeFetch({ body: fixture('torznab-empty.xml') }, captured),
    );
    const [raw] = captured;
    if (!raw) throw new Error('expected the client to fetch');
    expect(new URL(raw).pathname).toBe('/api');
  });
});

describe('newznab client (issue #77)', () => {
  it('parses a recorded feed — torrent attrs absent, size fallbacks', async () => {
    const releases = await searchNewznab(
      BASE_REQUEST,
      fakeFetch({ body: fixture('newznab-search.xml') }),
    );
    expect(releases).toEqual([
      {
        title: 'Abbott.Elementary.S01E02.1080p.WEB-DD.x264-NTb',
        size: 241172224,
        seeders: null,
        leechers: null,
        downloadUrl: 'https://fixture.example/get_nzb.php?id=507001',
        guid: 'https://fixture.example/get_nzb.php?id=507001',
        category: 5070,
      },
      {
        // No enclosure length: the size element carries the byte count.
        title: 'Some.Movie.2010.720p.BluRay.x264',
        size: 5242880000,
        seeders: null,
        leechers: null,
        downloadUrl: 'https://fixture.example/get_nzb.php?id=200002',
        guid: 'https://fixture.example/get_nzb.php?id=200002',
        category: 2000,
      },
      {
        // No size element: falls back to the enclosure length; no category.
        title: 'No Size Element Release',
        size: 1048576,
        seeders: null,
        leechers: null,
        downloadUrl: 'https://fixture.example/get_nzb.php?id=200003',
        guid: 'https://fixture.example/get_nzb.php?id=200003',
        category: null,
      },
    ] satisfies IndexerRelease[]);
  });
});

describe('protocol errors (issue #77)', () => {
  it('maps auth and rate-limit statuses to typed codes', async () => {
    await expectClientError(
      searchTorznab(BASE_REQUEST, fakeFetch({ status: 401 })),
      'invalid_api_key',
    );
    await expectClientError(
      searchNewznab(BASE_REQUEST, fakeFetch({ status: 403 })),
      'invalid_api_key',
    );
    await expectClientError(
      searchTorznab(BASE_REQUEST, fakeFetch({ status: 429 })),
      'rate_limited',
    );
    await expectClientError(
      searchNewznab(BASE_REQUEST, fakeFetch({ status: 503 })),
      'unexpected_status_503',
    );
  });

  it('maps 401/403 on a keyless indexer to access_denied', async () => {
    // #240: a public indexer has no key to reject — the 401/403 means it
    // refuses anonymous requests, not that a stored credential is wrong.
    const keyless: IndexerSearchRequest = { ...BASE_REQUEST, apiKey: undefined };
    await expectClientError(
      searchTorznab(keyless, fakeFetch({ status: 401 })),
      'access_denied',
    );
    await expectClientError(
      searchNewznab(keyless, fakeFetch({ status: 403 })),
      'access_denied',
    );
  });

  it('maps malformed feeds to malformed_feed', async () => {
    // An HTML error page served with a 200 — no <rss> root to find.
    await expectClientError(
      searchTorznab(BASE_REQUEST, fakeFetch({ body: fixture('malformed.xml') })),
      'malformed_feed',
    );
    await expectClientError(
      searchNewznab(BASE_REQUEST, fakeFetch({ body: 'not xml at all <<<>>>' })),
      'malformed_feed',
    );
  });

  it('maps network failures to timeout/unreachable', async () => {
    const timeoutError = new Error('The operation was aborted');
    timeoutError.name = 'TimeoutError';
    await expectClientError(
      searchTorznab(BASE_REQUEST, fakeFetch({ error: timeoutError })),
      'timeout',
    );
    await expectClientError(
      searchTorznab(BASE_REQUEST, fakeFetch({ error: new TypeError('fetch failed') })),
      'unreachable',
    );
  });
});