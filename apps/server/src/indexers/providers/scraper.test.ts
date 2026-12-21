/**
 * Scraper provider tests (M17 slice D, #244): fixture-driven html table
 * mapping, inline-definition json endpoint mapping, pagination stop and
 * the per-search request budget, the per-media-type category mapping, the
 * probe static codes and the definition-resolution failure. Fixtures
 * only, per the #77 convention.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { IndexerRelease } from '@mediarr/shared';
import type { HttpFetch } from '../../media-servers/clients.js';
import { IndexerClientError, type IndexerSearchRequest } from '../clients.js';
import type { ScraperDefinition } from '../definitions/types.js';
import { createScraperProvider, scraperProvider } from './scraper.js';

const BASE_URL = 'https://scraper.example.org';
const SEARCH: IndexerSearchRequest = {
  baseUrl: BASE_URL,
  definition: 'proof-table',
  categories: [],
  query: 'Abbott Elementary',
};

const MAGNET =
  'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=abbott.elementary.s01e01.1080p.web-dd.p5.h264-ind';

function fixture(name: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- every call site passes a literal fixture name; the path is anchored to this test file
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8');
}

interface FakeReply {
  status?: number;
  body?: string;
  error?: Error;
}

interface CapturedCall {
  url: string;
  headers?: Record<string, string>;
}

/**
 * Fetch double: one reply per call in order, the last reply repeating —
 * pagination walks pages until the budget or an empty page stops it.
 */
function fakeFetch(replies: FakeReply | FakeReply[], captured?: CapturedCall[]): HttpFetch {
  const queue = Array.isArray(replies) ? replies : [replies];
  let call = 0;
  return async (url, init) => {
    captured?.push({ url, headers: init?.headers });
    // eslint-disable-next-line security/detect-object-injection -- the reply queue is fixed test-fixture state indexed by call number
    const reply = (call < queue.length ? queue[call] : queue[queue.length - 1]) as FakeReply;
    call += 1;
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

/** A provider whose definition map holds exactly one inline definition. */
function providerWith(definition: ScraperDefinition) {
  return createScraperProvider(new Map([[definition.id, definition]]));
}

/** A minimal table page carrying `count` rows (zero = an empty page). */
function tablePage(count: number): string {
  const rows = Array.from(
    { length: count },
    (_, index) =>
      `<tr class="result-row"><td class="cell-title"><a href="/download/${index}.torrent">Release ${index}</a></td></tr>`,
  ).join('');
  return `<html><body><table>${rows}</table></body></html>`;
}

const TITLE_SELECTOR = { title: { selector: '.cell-title a' }, downloadUrl: { selector: '.cell-title a', attr: 'href' } };

const PAGINATED: ScraperDefinition = {
  id: 'paginated',
  displayName: 'Paginated fixture',
  defaultBaseUrl: BASE_URL,
  searchPath: '/search/{query}/{page}/',
  format: 'html',
  rowsSelector: 'table tr.result-row',
  pagination: { maxRequests: 3 },
  fields: TITLE_SELECTOR,
};

const CATEGORIZED: ScraperDefinition = {
  ...PAGINATED,
  id: 'categorized',
  displayName: 'Categorized fixture',
  searchPath: '/search/{query}/{category}/',
  categories: { tv: 'tv-series', movies: 2000 },
  pagination: undefined,
};

const JSON_DEFINITION: ScraperDefinition = {
  id: 'inline-json',
  displayName: 'Inline JSON fixture',
  defaultBaseUrl: BASE_URL,
  searchPath: '/api/search?q={query}',
  format: 'json',
  itemsPath: 'results',
  fields: {
    title: { selector: 'name' },
    downloadUrl: { selector: 'magnet' },
    size: { selector: 'size' },
    seeders: { selector: 'seeders' },
    leechers: { selector: 'leechers' },
    guid: { selector: 'id' },
  },
};

describe('scraper provider (M17 slice D, #244)', () => {
  it('declares the protocol and opts out of the category gate', () => {
    expect(scraperProvider.protocol).toBe('scraper');
    // The definition's per-media-type mapping drives the search URL, so
    // #78's intersection gate must never skip a scraper row (#243's
    // posture for feeds).
    expect(scraperProvider.categoryAware).toBe(false);
  });

  it('maps a recorded table page into normalized releases', async () => {
    const captured: CapturedCall[] = [];
    const releases = await scraperProvider.search(SEARCH, {
      fetchImpl: fakeFetch({ body: fixture('scraper-table.html') }, captured),
    });
    expect(releases).toEqual([
      {
        // The magnet row: binary size units ("1.5 GB"), numeric counts,
        // the guid cell's data-id.
        title: 'Abbott Elementary S01E01 1080p WEB-DD P5 H264-iND',
        size: 1610612736,
        seeders: 23,
        leechers: 4,
        downloadUrl: MAGNET,
        guid: 'proof-1001',
        category: null,
      },
      {
        // The relative href resolved against the row's base URL; the
        // missing leecher cell stays null.
        title: 'Abbott Elementary S01E02 720p WEB-DL AAC2.0 H264-KOGi',
        size: 734003200,
        seeders: 128,
        leechers: null,
        downloadUrl: 'https://scraper.example.org/download/1002.torrent',
        guid: 'proof-1002',
        category: null,
      },
      {
        // Unparseable size/seeders text ("N/A", "1.2k") and no guid cell
        // stay null — the never-guess posture. The dead-link and no-link
        // rows are dropped before this point.
        title: 'Abbott Elementary S01E03 1080p WEB-DL DD P5 H264-iND',
        size: null,
        seeders: null,
        leechers: 17,
        downloadUrl: 'https://scraper.example.org/download/1003.torrent',
        guid: null,
        category: null,
      },
    ] satisfies IndexerRelease[]);
    // The query is URL-encoded into the template; the row's stored base
    // URL wins over the definition's default site.
    expect(captured.map((call) => call.url)).toEqual([
      'https://scraper.example.org/search/Abbott%20Elementary/all/',
    ]);
  });

  it('sends browser-like baseline headers', async () => {
    const captured: CapturedCall[] = [];
    await scraperProvider.search(SEARCH, {
      fetchImpl: fakeFetch({ body: fixture('scraper-table.html') }, captured),
    });
    const headers = captured[0]?.headers ?? {};
    expect(headers['User-Agent']).toContain('Mozilla/5.0');
    expect(headers['Accept']).toContain('text/html');
    expect(headers['Accept-Language']).toBeDefined();
  });

  it('maps a json endpoint through an inline definition', async () => {
    const provider = providerWith(JSON_DEFINITION);
    const body = JSON.stringify({
      results: [
        { name: 'JSON Release', magnet: MAGNET, size: 2048, seeders: 3, leechers: 1, id: 'j-1' },
        // A title without a download URL is dropped, as in the html path.
        { name: 'No magnet' },
      ],
    });
    const captured: CapturedCall[] = [];
    const releases = await provider.search(
      { ...SEARCH, definition: 'inline-json' },
      { fetchImpl: fakeFetch({ body }, captured) },
    );
    expect(releases).toEqual([
      {
        title: 'JSON Release',
        size: 2048,
        seeders: 3,
        leechers: 1,
        downloadUrl: MAGNET,
        guid: 'j-1',
        category: null,
      },
    ] satisfies IndexerRelease[]);
    expect(captured.map((call) => call.url)).toEqual([
      'https://scraper.example.org/api/search?q=Abbott%20Elementary',
    ]);
  });

  it('stops pagination on an empty page', async () => {
    const provider = providerWith(PAGINATED);
    const captured: CapturedCall[] = [];
    const releases = await provider.search(
      { ...SEARCH, definition: 'paginated' },
      { fetchImpl: fakeFetch([{ body: tablePage(2) }, { body: tablePage(0) }], captured) },
    );
    expect(releases).toHaveLength(2);
    // Page 1 answered with rows, page 2 was empty — pagination stopped
    // there; no next-link selector is needed.
    expect(captured.map((call) => call.url)).toEqual([
      'https://scraper.example.org/search/Abbott%20Elementary/1/',
      'https://scraper.example.org/search/Abbott%20Elementary/2/',
    ]);
  });

  it('enforces the per-search request budget', async () => {
    const provider = providerWith(PAGINATED);
    const captured: CapturedCall[] = [];
    // Every page answers with rows — the budget, not the content, stops it.
    await provider.search({ ...SEARCH, definition: 'paginated' }, {
      fetchImpl: fakeFetch({ body: tablePage(2) }, captured),
    });
    expect(captured).toHaveLength(3);
  });

  it('maps the per-media-type category into the search URL', async () => {
    const provider = providerWith(CATEGORIZED);
    const captured: CapturedCall[] = [];
    const fetchImpl = fakeFetch({ body: tablePage(1) }, captured);
    await provider.search(
      { ...SEARCH, definition: 'categorized', mediaType: 'tv' },
      { fetchImpl },
    );
    await provider.search(
      { ...SEARCH, definition: 'categorized', mediaType: 'movies' },
      { fetchImpl },
    );
    // An unmapped media type substitutes the empty string (#244).
    await provider.search({ ...SEARCH, definition: 'categorized' }, { fetchImpl });
    expect(captured.map((call) => call.url)).toEqual([
      'https://scraper.example.org/search/Abbott%20Elementary/tv-series/',
      'https://scraper.example.org/search/Abbott%20Elementary/2000/',
      'https://scraper.example.org/search/Abbott%20Elementary//',
    ]);
  });

  it('slices results to the request limit', async () => {
    const releases = await scraperProvider.search(
      { ...SEARCH, limit: 2 },
      { fetchImpl: fakeFetch({ body: fixture('scraper-table.html') }) },
    );
    expect(releases).toHaveLength(2);
  });

  it('rejects an unparseable json page with a static code', async () => {
    const provider = providerWith(JSON_DEFINITION);
    await expectProviderError(
      provider.search({ ...SEARCH, definition: 'inline-json' }, {
        fetchImpl: fakeFetch({ body: 'not json' }),
      }),
      'malformed_page',
    );
    // A json body that parses but carries no items array at itemsPath is
    // the same static failure.
    await expectProviderError(
      provider.search({ ...SEARCH, definition: 'inline-json' }, {
        fetchImpl: fakeFetch({ body: '{"results":{}}' }),
      }),
      'malformed_page',
    );
  });

  it('keeps html parsing lenient — garbage is an empty page, not a failure', async () => {
    // linkedom is as lenient about broken markup as the wire parser: a
    // structurally wrong page yields zero rows (and an empty page is the
    // pagination stop signal), never a thrown error.
    const releases = await scraperProvider.search(SEARCH, {
      fetchImpl: fakeFetch({ body: '<<<scraper.example.org truncated' }),
    });
    expect(releases).toEqual([]);
  });

  it('fails a row whose definition no longer resolves with a static code', async () => {
    const captured: CapturedCall[] = [];
    const fetchImpl = fakeFetch({ body: fixture('scraper-table.html') }, captured);
    await expectProviderError(
      scraperProvider.search({ ...SEARCH, definition: 'gone' }, { fetchImpl }),
      'unknown_definition',
    );
    await expectProviderError(
      scraperProvider.search({ ...SEARCH, definition: undefined }, { fetchImpl }),
      'unknown_definition',
    );
    const probe = await scraperProvider.probe(
      { baseUrl: BASE_URL, categories: [] },
      { fetchImpl },
    );
    expect(probe).toEqual({ ok: false, message: 'unknown_definition' });
    // The failure is resolved before any request.
    expect(captured).toHaveLength(0);
  });

  it('probes the first search page and maps failures to static codes', async () => {
    const probeConfig = { baseUrl: BASE_URL, categories: [], definition: 'proof-table' };
    const captured: CapturedCall[] = [];
    const outcome = await scraperProvider.probe(probeConfig, {
      fetchImpl: fakeFetch({ body: fixture('scraper-table.html') }, captured),
    });
    expect(outcome).toEqual({ ok: true });
    // The probe query is the health-probe constant (#79), page 1.
    expect(captured.map((call) => call.url)).toEqual([
      'https://scraper.example.org/search/mediarr/all/',
    ]);
    // A valid-but-empty page is healthy (#79's posture).
    expect(
      await scraperProvider.probe(probeConfig, {
        fetchImpl: fakeFetch({ body: tablePage(0) }),
      }),
    ).toEqual({ ok: true });
    expect(
      await scraperProvider.probe(probeConfig, {
        fetchImpl: fakeFetch({ status: 404 }),
      }),
    ).toEqual({ ok: false, message: 'unexpected_status_404' });
    // A keyless scraper row refused with 401/403 is access_denied (#240).
    expect(
      await scraperProvider.probe(probeConfig, {
        fetchImpl: fakeFetch({ status: 403 }),
      }),
    ).toEqual({ ok: false, message: 'access_denied' });
    expect(
      await scraperProvider.probe(probeConfig, {
        fetchImpl: fakeFetch({ status: 429 }),
      }),
    ).toEqual({ ok: false, message: 'rate_limited' });
    expect(
      await scraperProvider.probe(probeConfig, {
        fetchImpl: fakeFetch({ error: new Error('boom') }),
      }),
    ).toEqual({ ok: false, message: 'unreachable' });
  });

  it('keeps the grabbable-link gate over an expanded download template', async () => {
    // The template expands before the gate (M17 slice F, #246) — a
    // template that yields a non-magnet, non-http(s) value cannot smuggle
    // a row past resolveDownloadUrl; the row drops exactly as a dead href
    // would in the wire protocols.
    const provider = providerWith({
      ...JSON_DEFINITION,
      id: 'templated',
      displayName: 'Templated fixture',
      downloadUrlTemplate: 'ftp.example:{value}',
    });
    const body = JSON.stringify({
      results: [
        { name: 'Templated', magnet: 'x', size: '1', seeders: '1', leechers: '0', id: 't-1' },
      ],
    });
    const releases = await provider.search({ ...SEARCH, definition: 'templated' }, {
      fetchImpl: fakeFetch({ body }),
    });
    expect(releases).toEqual([]);
  });
});