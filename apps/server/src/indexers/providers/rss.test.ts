/**
 * RSS provider tests (M17 slice C, #243): fixture-driven parsing and
 * mapping, client-side query filtering, verbatim feed-URL fetching, probe
 * static codes, and the end-to-end grab of a searched release — M10's grab
 * layer accepts the magnet/.torrent links public feeds carry. Fixtures
 * only, per the #77 convention.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type {
  DownloadAcquisitionDefaults,
  DownloadClientDto,
  IndexerRelease,
  TorrentAddRequest,
  TvGrabRequest,
} from '@mediarr/shared';
import { createGrabService } from '../../grabs/service.js';
import type { DownloadGrabNewRow, DownloadGrabStore, GrabVerdict } from '../../grabs/store.js';
import type { HttpFetch } from '../../media-servers/clients.js';
import { IndexerClientError, type IndexerSearchRequest } from '../clients.js';
import type { IndexerProbeConfig } from './contract.js';
import { rssProvider } from './rss.js';

const FEED_URL = 'https://rss.example.org/feed';
const SEARCH: IndexerSearchRequest = {
  baseUrl: FEED_URL,
  categories: [],
  query: 'Abbott Elementary',
};

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8');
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

/** Asserts the provider rejects with an IndexerClientError carrying `code`. */
async function expectProviderError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(IndexerClientError);
    expect((error as IndexerClientError).code).toBe(code);
    return;
  }
  throw new Error(`Expected the provider to reject with ${code}`);
}

/** The magnet item's info hash — the torrentId a client would report. */
const MAGNET_HASH = '0123456789abcdef0123456789abcdef01234567';
const MAGNET_ITEM = `magnet:?xt=urn:btih:${MAGNET_HASH}&dn=abbott.elementary.s02e05`;
const ATTR_MAGNET = 'magnet:?xt=urn:btih:00112233445566778899aabbccddeeff00112233';

describe('rss provider (M17 slice C, #243)', () => {
  it('maps a recorded feed into normalized releases', async () => {
    const releases = await rssProvider.search(
      SEARCH,
      { fetchImpl: fakeFetch({ body: fixture('rss-search.xml') }) },
    );
    expect(releases).toEqual([
      {
        // Enclosure item: size from the enclosure length, seeders/leechers
        // from the attrs a torznab-shaped feed echoes, and the text
        // <category> stays null (the never-guess posture).
        title: 'Abbott Elementary S01E02 1080p WEB-DD P5 H264-iND',
        size: 356517240,
        seeders: 23,
        leechers: 4,
        downloadUrl: 'https://tracker.example.org/download/1001.torrent',
        guid: 'rss-item-1001',
        category: null,
      },
      {
        // Magnet carried by <link>: no enclosure, no size, no counts. The
        // details-page-only and title-less fixture items are dropped
        // before this point — a raw feed's detail page is not a download.
        title: 'Abbott Elementary S02E05 720p WEB-DL AAC2.0 H264-KOGi',
        size: null,
        seeders: null,
        leechers: null,
        downloadUrl: MAGNET_ITEM,
        guid: 'rss-item-1002',
        category: null,
      },
      {
        // Magnet from a torznab-style magneturl attr; the attr seeders map.
        title: 'Abbott Elementary S01E01 1080p WEB-DL DD P5 H264-iND',
        size: null,
        seeders: 1,
        leechers: null,
        downloadUrl: ATTR_MAGNET,
        guid: 'rss-item-1003',
        category: null,
      },
    ] satisfies IndexerRelease[]);
  });

  it('answers an empty feed with no results', async () => {
    const releases = await rssProvider.search(
      { ...SEARCH, query: 'anything' },
      { fetchImpl: fakeFetch({ body: fixture('rss-empty.xml') }) },
    );
    expect(releases).toEqual([]);
  });

  it('filters by query tokens, case-insensitively', async () => {
    const fetchImpl = fakeFetch({ body: fixture('rss-search.xml') });
    // Every whitespace-separated token must appear in the title; a query
    // naming a second episode only matches that release.
    const multi = await rssProvider.search(
      { ...SEARCH, query: 'elementary S02E05' },
      { fetchImpl },
    );
    expect(multi.map((release) => release.title)).toEqual([
      'Abbott Elementary S02E05 720p WEB-DL AAC2.0 H264-KOGi',
    ]);
    const upper = await rssProvider.search(
      { ...SEARCH, query: 'ABBOTT ELEMENTARY' },
      { fetchImpl },
    );
    expect(upper).toHaveLength(3);
    const none = await rssProvider.search({ ...SEARCH, query: 'The Office' }, { fetchImpl });
    expect(none).toEqual([]);
  });

  it('caps results at the requested limit after filtering', async () => {
    const releases = await rssProvider.search(
      { ...SEARCH, limit: 2 },
      { fetchImpl: fakeFetch({ body: fixture('rss-search.xml') }) },
    );
    expect(releases).toHaveLength(2);
  });

  it('fetches the feed URL verbatim — no api path, no wire parameters', async () => {
    const captured: string[] = [];
    // Feed URLs may carry query parameters (#243 — category feeds); the
    // provider fetches the stored URL untouched, adding nothing.
    const feedUrl = 'https://rss.example.org/feed?cat=5040';
    await rssProvider.search(
      { ...SEARCH, baseUrl: feedUrl },
      { fetchImpl: fakeFetch({ body: fixture('rss-empty.xml') }, captured) },
    );
    const [url] = captured;
    if (!url) throw new Error('expected the provider to fetch');
    expect(url).toBe(feedUrl);
    // The torznab wire parameter is never appended; the cat above is the
    // feed's own query parameter.
    expect(new URL(url).searchParams.get('t')).toBeNull();
  });

  it('maps malformed input to malformed_feed', async () => {
    // fast-xml-parser reconstructs structure from almost anything, so the
    // code fires on the structure check: garbage input, and an HTML error
    // page served with a 200 (the recorded fixture).
    await expectProviderError(
      rssProvider.search(
        { ...SEARCH, query: 'q' },
        { fetchImpl: fakeFetch({ body: 'not xml at all <<<>>>' }) },
      ),
      'malformed_feed',
    );
    await expectProviderError(
      rssProvider.search(SEARCH, { fetchImpl: fakeFetch({ body: fixture('malformed.xml') }) }),
      'malformed_feed',
    );
  });
});

describe('rss provider probe (#243)', () => {
  const config: IndexerProbeConfig = { baseUrl: FEED_URL, categories: [] };

  it('marks a valid feed healthy — populated or empty', async () => {
    // Probe = fetch + parse (#243): a structurally valid feed proves
    // connectivity and the response shape; emptiness is not a failure.
    expect(
      await rssProvider.probe(config, { fetchImpl: fakeFetch({ body: fixture('rss-search.xml') }) }),
    ).toEqual({ ok: true });
    expect(
      await rssProvider.probe(config, { fetchImpl: fakeFetch({ body: fixture('rss-empty.xml') }) }),
    ).toEqual({ ok: true });
  });

  it('maps expected failures to static-code outcomes', async () => {
    const probe = (cfg: typeof config, reply: FakeReply) =>
      rssProvider.probe(cfg, { fetchImpl: fakeFetch(reply) });
    // Keyless feed refusals are access_denied (#240); a stored protocol
    // secret that is rejected stays invalid_api_key.
    expect(await probe(config, { status: 401 })).toEqual({
      ok: false,
      message: 'access_denied',
    });
    expect(await probe({ ...config, apiKey: 'secret' }, { status: 403 })).toEqual({
      ok: false,
      message: 'invalid_api_key',
    });
    expect(await probe(config, { status: 429 })).toEqual({ ok: false, message: 'rate_limited' });
    expect(await probe(config, { status: 503 })).toEqual({
      ok: false,
      message: 'unexpected_status_503',
    });
    expect(await probe(config, { body: fixture('malformed.xml') })).toEqual({
      ok: false,
      message: 'malformed_feed',
    });
    const timeout = new Error('The operation was aborted');
    timeout.name = 'TimeoutError';
    expect(await probe(config, { error: timeout })).toEqual({ ok: false, message: 'timeout' });
    expect(await probe(config, { error: new TypeError('fetch failed') })).toEqual({
      ok: false,
      message: 'unreachable',
    });
  });
});

describe('rss release grabs end-to-end (#243)', () => {
  const SERIES_ID = '11111111-1111-4111-8111-111111111111';

  it('pushes searched rss releases through the grab service', async () => {
    // Search the recorded feed, then grab what it returned: the M10 grab
    // layer accepts the magnet/.torrent links public feeds carry.
    const releases = await rssProvider.search(
      SEARCH,
      { fetchImpl: fakeFetch({ body: fixture('rss-search.xml') }) },
    );
    expect(releases).toHaveLength(3);

    const inserts: Array<{ row: DownloadGrabNewRow; episodeIds: string[] }> = [];
    const addCalls: Array<{ clientId: string; request: TorrentAddRequest }> = [];
    const client: DownloadClientDto = {
      id: 'c1',
      name: 'Home Transmission',
      type: 'transmission',
      url: 'http://localhost:9091',
      username: null,
      createdAt: '2026-12-18T00:00:00.000Z',
      health: null,
      seedRatioLimit: null,
      seedLimitMinutes: null,
      remotePathMappings: [],
    };
    const defaults: DownloadAcquisitionDefaults = {
      defaultClients: { tv: 'c1', movies: null, music: null, books: null },
      categories: { tv: 'tv', movies: 'movies', music: 'music', books: 'books' },
    };
    const grabStore: DownloadGrabStore = {
      async insert(row, episodeIds) {
        inserts.push({ row, episodeIds });
        return {
          ...row,
          id: `grab-${inserts.length}`,
          createdAt: new Date('2026-12-20T00:00:00Z'),
        };
      },
      async listBySeries() {
        return [];
      },
      async listByMovie() {
        return [];
      },
      async listByAlbum() {
        return [];
      },
      async listByBook() {
        return [];
      },
      async findByTorrent() {
        return null;
      },
      async findAlbumScope() {
        return null;
      },
      async findBookScope() {
        return null;
      },
      async stampStatusByTorrent() {
        return 0;
      },
      async setTorrentId() {},
      async grabsWithFiledItem() {
        return new Set<string>();
      },
      async listSent() {
        return [];
      },
      async expireSentGrabs() {
        return 0;
      },
      async grabsByGuids() {
        return new Map<string, GrabVerdict>();
      },
      async inFlightEpisodeIds() {
        return new Set<string>();
      },
      async inFlightMovieIds() {
        return new Set<string>();
      },
      async inFlightAlbumIds() {
        return new Set<string>();
      },
      async inFlightBookIds() {
        return new Set<string>();
      },
      async recentlyImportedEpisodeIds() {
        return new Set<string>();
      },
      async recentlyImportedMovieIds() {
        return new Set<string>();
      },
      async recentlyImportedAlbumIds() {
        return new Set<string>();
      },
      async recentlyImportedBookIds() {
        return new Set<string>();
      },
    };
    const service = createGrabService({
      moduleId: 'tv',
      grabStore,
      clientService: {
        async list() {
          return [client];
        },
        async addTorrent(clientId, request) {
          addCalls.push({ clientId, request });
          // A magnet add reports no id (the qBittorrent shape); the grab
          // layer then falls back to the magnet's info hash.
          return request.link.startsWith('magnet:')
            ? { id: null, name: null, duplicate: false }
            : { id: 'added-torrent-1', name: 'Release', duplicate: false };
        },
      },
      defaultsStore: {
        async getDefaults() {
          return defaults;
        },
      },
      rootFolderStore: {
        async getById() {
          return null;
        },
      },
      scopeExists: async () => true,
    });

    for (const release of releases) {
      const request: TvGrabRequest = {
        seriesId: SERIES_ID,
        title: release.title,
        downloadUrl: release.downloadUrl,
        guid: release.guid,
        size: release.size,
        seeders: release.seeders,
        category: release.category,
      };
      const row = await service.grab(request);
      expect(row.clientName).toBe('Home Transmission');
    }

    // Both link shapes reach the client verbatim: the enclosure .torrent
    // URL and the two magnets.
    expect(addCalls).toEqual([
      {
        clientId: 'c1',
        request: { link: 'https://tracker.example.org/download/1001.torrent', category: 'tv' },
      },
      { clientId: 'c1', request: { link: MAGNET_ITEM, category: 'tv' } },
      { clientId: 'c1', request: { link: ATTR_MAGNET, category: 'tv' } },
    ]);
    // The release snapshot rides the row, and the magnet adds fall back to
    // the info hash as their torrent id.
    expect(inserts.map((insert) => insert.row)).toEqual([
      expect.objectContaining({
        moduleId: 'tv',
        seriesId: SERIES_ID,
        title: 'Abbott Elementary S01E02 1080p WEB-DD P5 H264-iND',
        downloadUrl: 'https://tracker.example.org/download/1001.torrent',
        guid: 'rss-item-1001',
        size: 356517240,
        seeders: 23,
        torrentId: 'added-torrent-1',
        status: 'sent',
      }),
      expect.objectContaining({
        title: 'Abbott Elementary S02E05 720p WEB-DL AAC2.0 H264-KOGi',
        downloadUrl: MAGNET_ITEM,
        torrentId: MAGNET_HASH,
        status: 'sent',
      }),
      expect.objectContaining({
        downloadUrl: ATTR_MAGNET,
        torrentId: '00112233445566778899aabbccddeeff00112233',
        status: 'sent',
      }),
    ]);
  });
});