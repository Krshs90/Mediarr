import { describe, expect, it } from 'vitest';
import type { HttpFetch } from '../media-servers/clients.js';
import { fetchPlexLibraries, refreshPlexLibrary, walkPlexItems } from './plex.js';

interface FakeSpec {
  status?: number;
  xml?: string;
}

function fakeFetch(specs: Array<FakeSpec | Error>) {
  const calls: Array<{ url: string; method?: string; headers?: Record<string, string> }> = [];
  let index = 0;
  const fn: HttpFetch = async (url, init) => {
    calls.push({ url, method: init?.method, headers: init?.headers });
    const spec = specs[index++];
    if (spec === undefined) throw new Error('fakeFetch: no response left');
    if (spec instanceof Error) throw spec;
    return {
      status: spec.status ?? 200,
      headers: { get: () => null },
      json: async () => ({}),
      text: async () => spec.xml ?? '',
    };
  };
  return { fn, calls };
}

const SECTIONS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<MediaContainer size="2" machineIdentifier="abc123">
  <Directory key="1" id="1" title="Movies" type="movie" agent="plex.movie" scanner="plex.movie" installed="1">
    <Location path="/data/movies"/>
  </Directory>
  <Directory key="2" id="2" title="Shows" type="show" agent="plex.tv.show">
    <Location path="/data/tv"/>
  </Directory>
</MediaContainer>`;

const META_SHAWSHANK =
  '<Metadata ratingKey="1" key="/library/metadata/1" guid="plex://movie/5f1f" title="Shawshank" titleSort="shawshank" type="movie" year="1994" thumb="/library/thumb/1.jpg" addedAt="946684800" updatedAt="1600000000" originallyAvailableAt="1994-10-14" />';

const META_FIGHT_CLUB =
  '<Metadata ratingKey="2" title="Fight Club" type="movie" year="1999" addedAt="946684800" />';

const META_NO_DATES =
  '<Metadata ratingKey="3" title="Bare" type="movie" addedAt="0" />';

// Episode metadata with the Media/Part file location and series-linkage
// attributes the TV import (issue #86) relies on.
const META_EPISODE =
  '<Metadata ratingKey="10" key="/library/metadata/10" guid="xmldoc://abc" title="Pilot" type="episode" parentIndex="1" index="1" grandparentTitle="Breaking Bad" grandparentRatingKey="5" parentRatingKey="6" addedAt="1234567890">' +
  '<Media videoResolution="1080" id="9" duration="1"><Part file="/data/tv/Breaking Bad S01E01 Pilot.mkv" /></Media>' +
  '</Metadata>';

function itemsPage(totalSize: number, metas: string[]): string {
  return `<MediaContainer totalSize="${totalSize}" size="${metas.length}" offset="0">${metas.join('')}</MediaContainer>`;
}

describe('fetchPlexLibraries', () => {
  it('parses sections from XML and sends the Plex token header', async () => {
    const { fn, calls } = fakeFetch([{ xml: SECTIONS_XML }]);
    const libraries = await fetchPlexLibraries('http://plex.local:32400', 'plex-token', fn);
    expect(libraries).toEqual([
      { externalId: '1', contentType: 'movie', name: 'Movies', path: '/data/movies' },
      { externalId: '2', contentType: 'show', name: 'Shows', path: '/data/tv' },
    ]);
    expect(calls[0]?.url).toBe('http://plex.local:32400/library/sections');
    expect(calls[0]?.headers?.['X-Plex-Token']).toBe('plex-token');
  });

  it('handles the single-child collapse (one Directory is an object, not an array)', async () => {
    const { fn } = fakeFetch([
      {
        xml: '<MediaContainer size="1"><Directory key="5" title="Movies" type="movie"><Location path="/data/movies"/></Directory></MediaContainer>',
      },
    ]);
    const libraries = await fetchPlexLibraries('http://plex.local:32400', 'tok***', fn);
    expect(libraries).toHaveLength(1);
    expect(libraries[0]).toMatchObject({ externalId: '5', name: 'Movies' });
  });

  it('falls back to the id attribute and skips incomplete directories', async () => {
    const { fn } = fakeFetch([
      {
        xml: '<MediaContainer size="3"><Directory id="7" title="Home" type="home"/><Directory key="8" title="No type"/><Directory key="9" type="movie"/></MediaContainer>',
      },
    ]);
    const libraries = await fetchPlexLibraries('http://plex.local:32400', 'tok***', fn);
    expect(libraries).toEqual([
      { externalId: '7', contentType: 'home', name: 'Home', path: null },
    ]);
  });

  it('maps transport and payload failures to static codes', async () => {
    const cases: Array<[FakeSpec | Error, string]> = [
      [{ status: 401 }, 'unauthorized'],
      [{ status: 403 }, 'unauthorized'],
      [{ status: 502 }, 'unexpected_status_502'],
      [new TypeError('fetch failed'), 'unreachable'],
      [{ xml: '<html><body>not plex</body></html>' }, 'malformed_payload'],
      [{ xml: '' }, 'malformed_payload'],
    ];
    for (const [spec, code] of cases) {
      const { fn } = fakeFetch([spec]);
      await expect(fetchPlexLibraries('http://plex.local:32400', 'tok***', fn)).rejects.toMatchObject({
        code,
      });
    }
  });
});

describe('walkPlexItems', () => {
  it('pages through a section with container pagination', async () => {
    const { fn, calls } = fakeFetch([
      { xml: itemsPage(3, [META_SHAWSHANK, META_FIGHT_CLUB]) },
      { xml: itemsPage(3, [META_NO_DATES]) },
    ]);
    const items = await walkPlexItems('http://plex.local:32400', '1', 'plex-token', fn);
    expect(items).toHaveLength(3);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe(
      'http://plex.local:32400/library/sections/1/all?X-Plex-Container-Start=0&X-Plex-Container-Size=100',
    );
    expect(calls[1]?.url).toContain('X-Plex-Container-Start=2');
  });

  it('encodes the section key into the path', async () => {
    const { fn, calls } = fakeFetch([{ xml: itemsPage(0, []) }]);
    const items = await walkPlexItems('http://plex.local:32400', 'my section', 'tok***', fn);
    expect(items).toHaveLength(0);
    expect(calls[0]?.url).toContain('/library/sections/my%20section/all');
  });

  it('maps metadata attributes, converting Plex epoch seconds', async () => {
    const { fn } = fakeFetch([{ xml: itemsPage(1, [META_SHAWSHANK]) }]);
    const [item] = await walkPlexItems('http://plex.local:32400', '1', 'tok***', fn);
    expect(item).toEqual({
      externalId: '1',
      title: 'Shawshank',
      sortTitle: 'shawshank',
      contentType: 'movie',
      year: 1994,
      guid: 'plex://movie/5f1f',
      thumbKey: '/library/thumb/1.jpg',
      addedAt: new Date(946_684_800_000),
      updatedAt: new Date(1_600_000_000_000),
      // Plex reports an mtime, so it never fingerprints (issue #97).
      changeKey: null,
      details: { originallyAvailableAt: '1994-10-14' },
    });
  });

  it('captures episode file paths, numbering and series linkage (issue #86)', async () => {
    const { fn } = fakeFetch([{ xml: itemsPage(1, [META_EPISODE]) }]);
    const [item] = await walkPlexItems('http://plex.local:32400', '2', 'tok***', fn);
    expect(item).toMatchObject({
      externalId: '10',
      title: 'Pilot',
      contentType: 'episode',
      details: {
        filePath: '/data/tv/Breaking Bad S01E01 Pilot.mkv',
        seasonNumber: 1,
        episodeNumber: 1,
        seriesTitle: 'Breaking Bad',
        seriesRatingKey: '5',
      },
    });
  });

  it('takes the first Part when an episode has several', async () => {
    const multi =
      '<Metadata ratingKey="11" title="Pilot" type="episode" parentIndex="1" index="1">' +
      '<Media id="9"><Part file="/data/a.mkv" /><Part file="/data/b.mkv" /></Media>' +
      '</Metadata>';
    const { fn } = fakeFetch([{ xml: itemsPage(1, [multi]) }]);
    const [item] = await walkPlexItems('http://plex.local:32400', '2', 'tok***', fn);
    expect(item?.details).toMatchObject({ filePath: '/data/a.mkv' });
  });

  it('treats zero and missing timestamps as unknown and skips titleless metadata', async () => {
    const { fn } = fakeFetch([
      {
        xml: itemsPage(2, [
          META_NO_DATES,
          '<Metadata ratingKey="3" title="No dates" type="movie" />',
          '<Metadata ratingKey="4" type="movie" />',
        ]),
      },
    ]);
    const items = await walkPlexItems('http://plex.local:32400', '1', 'tok***', fn);
    expect(items).toHaveLength(2);
    expect(items[0]?.addedAt).toBeNull();
    expect(items[0]?.updatedAt).toBeNull();
    expect(items[0]?.details).toBeNull();
    expect(items[1]?.externalId).toBe('3');
    expect(items[1]?.year).toBeNull();
  });

  it('stops on an empty page even when totalSize is overstated', async () => {
    const { fn, calls } = fakeFetch([{ xml: itemsPage(999, []) }]);
    const items = await walkPlexItems('http://plex.local:32400', '1', 'tok***', fn);
    expect(items).toHaveLength(0);
    expect(calls).toHaveLength(1);
  });

  it('maps a payload without MediaContainer to malformed_payload', async () => {
    const { fn } = fakeFetch([{ xml: '<html><body>gateway error</body></html>' }]);
    await expect(
      walkPlexItems('http://plex.local:32400', '1', 'tok***', fn),
    ).rejects.toMatchObject({ code: 'malformed_payload' });
  });
});

describe('refreshPlexLibrary (#294)', () => {
  it('POSTs the section refresh with the Plex token header', async () => {
    // The section-scoped scan the import pipeline triggers after placing
    // files (#294); any 2xx is success — the response body is not read.
    const { fn, calls } = fakeFetch([{}]);
    await refreshPlexLibrary('http://plex.local:32400', '2', 'plex-token', fn);
    expect(calls[0]?.url).toBe('http://plex.local:32400/library/sections/2/refresh');
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.headers?.['X-Plex-Token']).toBe('plex-token');
  });

  it('encodes the section key into the path', async () => {
    const { fn, calls } = fakeFetch([{}]);
    await refreshPlexLibrary('http://plex.local:32400', 'my section', 'tok***', fn);
    expect(calls[0]?.url).toContain('/library/sections/my%20section/refresh');
  });

  it('maps transport and status failures to static codes', async () => {
    const timeout = new Error('The operation was aborted');
    timeout.name = 'TimeoutError';
    const cases: Array<[FakeSpec | Error, string]> = [
      [{ status: 401 }, 'unauthorized'],
      [{ status: 403 }, 'unauthorized'],
      [{ status: 502 }, 'unexpected_status_502'],
      [timeout, 'timeout'],
      [new TypeError('fetch failed'), 'unreachable'],
    ];
    for (const [spec, code] of cases) {
      const { fn } = fakeFetch([spec]);
      await expect(
        refreshPlexLibrary('http://plex.local:32400', '2', 'plex-token', fn),
      ).rejects.toMatchObject({ code });
    }
  });
});