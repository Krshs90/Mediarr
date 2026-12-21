/**
 * The curated TPB definition tests (M17 slice F, #246). Fixtures only,
 * per the #77 convention: the recorded apibay responses — a real search's
 * items and the recorded no-results sentinel — through the provider's
 * full search path. No live site in CI.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { IndexerRelease } from '@mediarr/shared';
import type { HttpFetch } from '../../media-servers/clients.js';
import { type IndexerSearchRequest } from '../clients.js';
import { createScraperProvider } from '../providers/scraper.js';
import { tpbDefinition } from './tpb.js';

const SEARCH: IndexerSearchRequest = {
  baseUrl: 'https://apibay.org',
  definition: 'tpb',
  categories: [],
  query: 'ubuntu',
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

const provider = createScraperProvider(new Map([[tpbDefinition.id, tpbDefinition]]));

describe('the curated TPB definition (#246)', () => {
  it('maps recorded apibay items into magnet-bearing releases', async () => {
    const captured: string[] = [];
    const releases = await provider.search(SEARCH, {
      fetchImpl: recordingFetch([fixture('apibay-search.json')], captured),
    });
    // The bare info hash expands through the definition's template into
    // the magnet the grab layer accepts (M10); the same hash is the guid —
    // the cross-indexer dedupe identity (#78). Sizes and counts arrive as
    // raw digit strings and map through unchanged.
    expect(releases).toEqual([
      {
        title: 'Ubuntu 22.04 LTS',
        size: 3654957056,
        seeders: 34,
        leechers: 11,
        downloadUrl: 'magnet:?xt=urn:btih:2C6B6858D61DA9543D4231A71DB4B1C9264B0685',
        guid: '2C6B6858D61DA9543D4231A71DB4B1C9264B0685',
        category: null,
      },
      {
        title: 'Clinton D., Negus C. Ubuntu Linux Bible 11ed 2025',
        size: 8554738,
        seeders: 27,
        leechers: 0,
        downloadUrl: 'magnet:?xt=urn:btih:232CD67EB3FFBD7C37BF9EC3EE887417E5AE1EE6',
        guid: '232CD67EB3FFBD7C37BF9EC3EE887417E5AE1EE6',
        category: null,
      },
      {
        title: 'Udemy - The Complete Ubuntu Linux Server Administration Course',
        size: 1112120097,
        seeders: 18,
        leechers: 5,
        downloadUrl: 'magnet:?xt=urn:btih:29F629D0586EFE2F2327ECD7DBC63797437AACDE',
        guid: '29F629D0586EFE2F2327ECD7DBC63797437AACDE',
        category: null,
      },
      {
        title: 'LaCroix J. Mastering Ubuntu Server...Linux Server...4ed 2022',
        size: 23640927,
        seeders: 10,
        leechers: 0,
        downloadUrl: 'magnet:?xt=urn:btih:D2E30F9D9759F618F9A5E1B7243A80BCC5CC0761',
        guid: 'D2E30F9D9759F618F9A5E1B7243A80BCC5CC0761',
        category: null,
      },
    ] satisfies IndexerRelease[]);
    // The apibay endpoint: the query URL-encoded, no page or category —
    // the endpoint caps a response at 100 items, so no pagination.
    expect(captured).toEqual(['https://apibay.org/q.php?q=ubuntu']);
  });

  it('drops the recorded no-results sentinel instead of making a magnet', async () => {
    // The sentinel (verified 2026-12-20) is a single item named "No
    // results returned" carrying an all-zero info hash — the downloadUrl
    // capture's lookahead refuses the zero hash, so the row drops and a
    // search for nothing returns nothing (never-guess, #77).
    const releases = await provider.search(SEARCH, {
      fetchImpl: recordingFetch([fixture('apibay-empty.json')], []),
    });
    expect(releases).toEqual([]);
  });
});