/**
 * The curated 1337x definition tests (M17 slice F, #246). Fixtures only,
 * per the #77 convention: a recorded category-search page (four rows
 * trimmed from the live 40-row response) and the recorded page 1337x
 * answers a no-result search with — HTTP 200 carrying an error-shaped
 * page without a result table — through the provider's full search path.
 * No live site in CI.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { IndexerRelease } from '@mediarr/shared';
import type { HttpFetch } from '../../media-servers/clients.js';
import { type IndexerSearchRequest } from '../clients.js';
import { createScraperProvider } from '../providers/scraper.js';
import { definition1337x } from './1337x.js';

const SEARCH: IndexerSearchRequest = {
  baseUrl: 'https://www.1337x.to',
  definition: '1337x',
  categories: [],
  query: 'star',
  mediaType: 'movies',
};

function fixture(name: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- every call site passes a literal fixture name; the path is anchored to this test file
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8');
}

/** Fetch double: one body per call in order, the last body repeating. */
function recordingFetch(bodies: string[], captured: string[]): HttpFetch {
  let call = 0;
  return async (url) => {
    captured.push(url);
    const body = bodies[Math.min(call, bodies.length - 1)] ?? '';
    call += 1;
    return {
      status: 200,
      headers: { get: () => null },
      json: async () => ({}),
      text: async () => body,
    };
  };
}

const provider = createScraperProvider(new Map([[definition1337x.id, definition1337x]]));

describe('the curated 1337x definition (#246)', () => {
  it('maps recorded category-search rows, stopping on the no-result page', async () => {
    const captured: string[] = [];
    // Page 1 carries rows; the recorded no-result page stops the walk —
    // the two-page budget is never reached.
    const releases = await provider.search(SEARCH, {
      fetchImpl: recordingFetch(
        [fixture('1337x-search.html'), fixture('1337x-empty.html')],
        captured,
      ),
    });
    expect(releases).toEqual([
      {
        title: 'Solo: A Star Wars Story (2018) [BluRay] [1080p] [YTS] [YIFY]',
        // The size capture lifted the size text out of the cell's nested
        // mobile duplicate ("2.2 GB" beside a seeds span); binary units.
        size: 2362232013,
        seeders: 15003,
        leechers: 6023,
        // Search-only shape (#246): the row's only link is the detail
        // page — resolved to an absolute http(s) URL, so the row displays
        // fully, and the grab layer rejects it (isGrabbableLink, M10)
        // until detail-page resolution lands in the follow-up.
        downloadUrl:
          'https://www.1337x.to/torrent/3223403/Solo-A-Star-Wars-Story-2018-BluRay-1080p-YTS-YIFY/',
        // The site's torrent id — no info hash exists on the search row.
        guid: '3223403',
        category: null,
      },
      {
        title: 'Solo: A Star Wars Story (2018) [BluRay] [720p] [YTS] [YIFY]',
        size: 1181116006,
        seeders: 8290,
        leechers: 3180,
        downloadUrl:
          'https://www.1337x.to/torrent/3222964/Solo-A-Star-Wars-Story-2018-BluRay-720p-YTS-YIFY/',
        guid: '3222964',
        category: null,
      },
      {
        title: 'Star Wars: Episode IX - The Rise of Skywalker (2019) [1080p] [BluRay] [5.1] [YTS] [YIFY]',
        size: 2791728742,
        seeders: 6723,
        leechers: 3283,
        downloadUrl:
          'https://www.1337x.to/torrent/4356543/Star-Wars-Episode-IX-The-Rise-of-Skywalker-2019-1080p-BluRay-5-1-YTS-YIFY/',
        guid: '4356543',
        category: null,
      },
      {
        title: 'A Star Is Born (2018) [WEBRip] [1080p] [YTS] [YIFY]',
        size: 2362232013,
        seeders: 6552,
        leechers: 1660,
        downloadUrl: 'https://www.1337x.to/torrent/3522445/A-Star-Is-Born-2018-WEBRip-1080p-YTS-YIFY/',
        guid: '3522445',
        category: null,
      },
    ] satisfies IndexerRelease[]);
    // The category mapping narrows the search (movies → the site's own
    // 'Movies' slug) and the {page} walk runs until the no-result page.
    expect(captured).toEqual([
      'https://www.1337x.to/category-search/star/Movies/1/',
      'https://www.1337x.to/category-search/star/Movies/2/',
    ]);
  });

  it('substitutes the empty category for an unmapped media type', async () => {
    const captured: string[] = [];
    // Books maps no category (#246): the empty-category URL is the shape
    // 1337x answers with its no-result page — a healthy empty search, not
    // a failure, and the zero-row page stops the walk after page 1.
    const releases = await provider.search({ ...SEARCH, mediaType: 'books' }, {
      fetchImpl: recordingFetch([fixture('1337x-empty.html')], captured),
    });
    expect(releases).toEqual([]);
    expect(captured).toEqual(['https://www.1337x.to/category-search/star//1/']);
  });

  it('keeps the recorded captures free of inline event handlers', () => {
    // CodeQL analyzes inline event handlers in captured HTML as script —
    // js/xss-through-dom flagged the recorded sort-dropdown onchange
    // handler (PR #253 alerts #30/#31). The fixtures are parse inputs —
    // the provider never executes page JS — so re-recorded captures must
    // not carry handlers back in.
    for (const name of ['1337x-search.html', '1337x-empty.html']) {
      expect(fixture(name), name).not.toMatch(/\son[a-z]+\s*=/i);
    }
  });
});