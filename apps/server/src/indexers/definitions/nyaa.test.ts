/**
 * The curated Nyaa definition tests (M17 slice F, #246). Fixtures only,
 * per the #77 convention: a recorded search page — five rows trimmed from
 * a real 75-row response, the row layout being uniform across all of them
 * — through the provider's full search path. No live site in CI.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { HttpFetch } from '../../media-servers/clients.js';
import { type IndexerSearchRequest } from '../clients.js';
import { createScraperProvider } from '../providers/scraper.js';
import { nyaaDefinition } from './nyaa.js';

const SEARCH: IndexerSearchRequest = {
  baseUrl: 'https://nyaa.si',
  definition: 'nyaa',
  categories: [],
  query: 'naruto',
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

const provider = createScraperProvider(new Map([[nyaaDefinition.id, nyaaDefinition]]));

describe('the curated Nyaa definition (#246)', () => {
  it('maps recorded result rows into magnet-bearing releases', async () => {
    const captured: string[] = [];
    const releases = await provider.search(SEARCH, {
      fetchImpl: recordingFetch([fixture('nyaa-search.html')], captured),
    });
    expect(releases).toHaveLength(5);
    // The row layout is position-based — the count cells carry no classes
    // — so the fixture pins it: the name cell's link text, the size cell
    // in binary units ("553.7 MiB"), and the pure-number count cells.
    expect(releases.map((release) => release.title)).toEqual([
      '[Naruto-Kun.Hu] Black Clover S2 - 12 [1080p].mkv',
      'Boruto - Naruto Next Generations (2017) Parte 1 [BluRay.Mux.1080p.x264.EAC3.ITA.FLAC.JPN.Subs.Ita.Eng] [47.3GB] [stress]',
      'Boruto - Naruto the Movie (2015) [BluRay.Mux.1036p.x264.FLAC.ITA.JPN.Subs.Ita.Eng] [13.9GB] [stress]',
      '[Naruto-Kun.Hu] Bleach - 072 [1080p].mkv',
      'The Last - Naruto the Movie (2014) [BluRay.Mux.1080p.x264.FLAC.ITA.JPN.Subs.Ita.Eng] [10.4GB] [stress]',
    ]);
    // The guid is the info hash captured out of the row magnet — the
    // cross-indexer dedupe identity (#78), format-compatible with tpb.
    expect(releases.map((release) => release.guid)).toEqual([
      '8121e1238a30673a8cbd37ef3a1b0c9fba5d9a5d',
      'd960f96861282e9911627fe4d546f232418d321b',
      '2f68eb36e05684cca7ed91939675d7c615ee1eb2',
      '36959a12e47ca2469f695c5f4f669277519953c7',
      '109971b7a5903ba3dff7c635151d44e0ec34b20a',
    ]);
    expect(releases.map((release) => [release.size, release.seeders, release.leechers])).toEqual([
      [580596531, 14, 1],
      [50787988275, 5, 6],
      [14925011354, 13, 5],
      [394684006, 59, 2],
      [11274289152, 46, 8],
    ]);
    // The row magnet passes the grabbable gate verbatim (trackers and
    // display name included); the first row's full shape is pinned here,
    // the rest by the scheme prefix and the guids above.
    expect(releases[0]?.downloadUrl).toMatch(
      /^magnet:\?xt=urn:btih:8121e1238a30673a8cbd37ef3a1b0c9fba5d9a5d&/,
    );
    for (const release of releases) {
      expect(release.downloadUrl?.startsWith('magnet:?xt=urn:btih:')).toBe(true);
    }
    // The search URL: the site's own filter parameters, the query encoded,
    // no page or category — Nyaa's taxonomy is anime-centric and does not
    // map onto Mediarr's media types, so every category is searched.
    expect(captured).toEqual(['https://nyaa.si/?f=0&c=0_0&q=naruto']);
  });
});