import { describe, expect, it } from 'vitest';
import type { HttpFetch } from '../media-servers/clients.js';
import {
  fetchJellyfinLibraries,
  jellyfinDateToMs,
  jellyfinItemChangeKey,
  jellyfinTicksToMs,
  msToJellyfinTicks,
  refreshJellyfinLibrary,
  walkJellyfinItems,
} from './jellyfin.js';

// Reference values, not derived from the implementation:
// 621355968000000000 ticks = 1970-01-01T00:00:00Z (the classic Unix offset
// of 62135596800 seconds × 10^7 ticks/second);
// 637134336000000000 ticks = 2020-01-01T00:00:00Z.
const EPOCH_TICKS = '621355968000000000';
const TICKS_2020 = '637134336000000000';
const MS_2020 = 1_577_836_800_000;
// The exact shape a live Jellyfin 12.4 returned during #97 verification:
// ISO-8601 with seven fractional digits, not .NET ticks.
const ISO_2022_LIVE = '2022-11-21T11:40:14.0000000Z';

interface FakeSpec {
  status?: number;
  body?: unknown;
  jsonThrows?: boolean;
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
      json: async () => {
        if (spec.jsonThrows) throw new SyntaxError('Unexpected token < in JSON');
        return spec.body;
      },
      text: async () => JSON.stringify(spec.body ?? ''),
    };
  };
  return { fn, calls };
}

describe('jellyfin tick conversion', () => {
  it('converts the .NET epoch to the Unix epoch', () => {
    expect(jellyfinTicksToMs(EPOCH_TICKS)?.toISOString()).toBe('1970-01-01T00:00:00.000Z');
    expect(jellyfinTicksToMs(621_355_968_000_000_000)?.toISOString()).toBe(
      '1970-01-01T00:00:00.000Z',
    );
  });

  it('converts a known modern date from string and number ticks', () => {
    expect(jellyfinTicksToMs(TICKS_2020)?.toISOString()).toBe('2020-01-01T00:00:00.000Z');
    expect(jellyfinTicksToMs(637_134_336_000_000_000)?.toISOString()).toBe(
      '2020-01-01T00:00:00.000Z',
    );
  });

  it('returns null for missing or nonsensical ticks', () => {
    for (const bad of [null, undefined, '', 0, -1, 'abc', Number.NaN]) {
      expect(jellyfinTicksToMs(bad)).toBeNull();
    }
  });

  it('emits exact ticks via BigInt and round-trips a modern date', () => {
    expect(msToJellyfinTicks(new Date(MS_2020))).toBe(TICKS_2020);
    expect(jellyfinTicksToMs(msToJellyfinTicks(new Date(MS_2020)))?.getTime()).toBe(MS_2020);
  });
});

describe('jellyfinDateToMs (issue #97)', () => {
  it('parses the ISO-8601 form Jellyfin 12.x serves', () => {
    // The live 12.4 value carried seven fractional digits; parsing must not
    // depend on that being trimmed.
    expect(jellyfinDateToMs(ISO_2022_LIVE)?.getTime()).toBe(
      new Date('2022-11-21T11:40:14Z').getTime(),
    );
  });

  it('keeps pure-digit strings on the ticks path', () => {
    expect(jellyfinDateToMs(TICKS_2020)?.toISOString()).toBe('2020-01-01T00:00:00.000Z');
    expect(jellyfinDateToMs(637_134_336_000_000_000)?.getTime()).toBe(MS_2020);
  });

  it('returns null for missing or unparseable values', () => {
    for (const bad of [null, undefined, '', 'not-a-date', 0, -1, Number.NaN]) {
      expect(jellyfinDateToMs(bad)).toBeNull();
    }
  });
});

describe('jellyfinItemChangeKey (issue #97)', () => {
  const base = {
    Name: 'Pilot',
    Path: '/data/tv/S01E01.mkv',
    ProductionYear: 2008,
    ParentIndexNumber: 1,
    IndexNumber: 1,
    SeriesName: 'Breaking Bad',
    DateCreated: ISO_2022_LIVE,
    ImageTags: { Primary: 'tag1' },
  };

  it('is stable for identical listings and a sha256 hex', () => {
    const first = jellyfinItemChangeKey(base);
    expect(first).toBe(jellyfinItemChangeKey({ ...base }));
    expect(first).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes when any hashed field changes', () => {
    const edits = [
      { ...base, Name: 'Pilot (remastered)' },
      { ...base, Path: '/data/tv/moved/S01E01.mkv' },
      { ...base, ProductionYear: 2009 },
      { ...base, ParentIndexNumber: 2 },
      { ...base, IndexNumber: 2 },
      { ...base, SeriesName: 'Better Call Bad' },
      { ...base, DateCreated: '2023-01-01T00:00:00.0000000Z' },
      { ...base, ImageTags: { Primary: 'tag2' } },
      // Provider ids join the fingerprint (#144 verification): a metadata
      // refresh that adds or changes ids must rewrite the row.
      { ...base, ProviderIds: { Tmdb: '1396' } },
      { ...base, ProviderIds: { Imdb: 'tt0111161', Tvdb: '99999' } },
      // A runtime probed after the first sync must reach the row (#298).
      { ...base, RunTimeTicks: 2_030_000_000 },
    ];
    for (const edited of edits) {
      expect(jellyfinItemChangeKey(edited)).not.toBe(jellyfinItemChangeKey(base));
    }
  });

  it('fingerprints provider ids canonically — dict order is not an edit', () => {
    expect(
      jellyfinItemChangeKey({ ...base, ProviderIds: { Tmdb: '1396', Imdb: 'tt0111161' } }),
    ).toBe(jellyfinItemChangeKey({ ...base, ProviderIds: { Imdb: 'tt0111161', Tmdb: '1396' } }));
    // Absent and empty provider ids normalize identically.
    expect(jellyfinItemChangeKey({ ...base, ProviderIds: {} })).toBe(jellyfinItemChangeKey(base));
  });

  it('ignores fields outside the fingerprint (metadata-only edits)', () => {
    // CommunityRating deliberately does not participate — the accepted
    // limitation vs 10.x DateModified.
    expect(jellyfinItemChangeKey({ ...base, CommunityRating: 9.1 })).toBe(
      jellyfinItemChangeKey(base),
    );
  });
});

describe('fetchJellyfinLibraries', () => {
  it('maps virtual folders and falls back to name-derived ids', async () => {
    const { fn, calls } = fakeFetch([
      {
        body: [
          { Name: 'Movies', CollectionType: 'movies', ItemId: 'folder-1', Locations: ['/data/movies'] },
          { Name: 'Photos', CollectionType: 'photos' },
        ],
      },
    ]);
    const libraries = await fetchJellyfinLibraries('http://jf.local:8096', 'api-key', fn);
    expect(libraries).toEqual([
      {
        externalId: 'folder-1',
        contentType: 'movies',
        name: 'Movies',
        path: '/data/movies',
      },
      { externalId: 'name:Photos', contentType: 'photos', name: 'Photos', path: null },
    ]);
    expect(calls[0]?.url).toBe('http://jf.local:8096/Library/VirtualFolders');
    // Dual headers: X-Emby-Token for 10.x, Token= inside Authorization for
    // 12.x, which rejects the legacy header (verified against 12.4, #64).
    expect(calls[0]?.headers?.['X-Emby-Token']).toBe('api-key');
    expect(calls[0]?.headers?.['Authorization']).toContain('Token="api-key"');
  });

  it('normalizes a single-folder payload and skips incomplete entries', async () => {
    const { fn } = fakeFetch([
      {
        body: { Name: 'TV', CollectionType: 'tvshows', ItemId: 'folder-2', Locations: ['/data/tv', '/data/extra'] },
      },
    ]);
    const libraries = await fetchJellyfinLibraries('http://jf.local:8096', 'api-key', fn);
    expect(libraries).toHaveLength(1);
    expect(libraries[0]).toMatchObject({ externalId: 'folder-2', contentType: 'tvshows', path: '/data/tv|/data/extra' });
  });

  it('maps transport and payload failures to static codes', async () => {
    const cases: Array<[FakeSpec | Error, string]> = [
      [{ status: 401 }, 'unauthorized'],
      [{ status: 500 }, 'unexpected_status_500'],
      [new TypeError('fetch failed'), 'unreachable'],
      [{ jsonThrows: true }, 'malformed_payload'],
    ];
    for (const [spec, code] of cases) {
      const { fn } = fakeFetch([spec]);
      await expect(
        fetchJellyfinLibraries('http://jf.local:8096', 'api-key', fn),
      ).rejects.toMatchObject({ code });
    }
  });
});

describe('walkJellyfinItems', () => {
  const item = {
    Id: 'i1',
    Name: 'Shawshank',
    Type: 'Movie',
    SortName: 'shawshank',
    ProductionYear: 1994,
    DateCreated: TICKS_2020,
    DateModified: TICKS_2020,
    RunTimeTicks: 10_800_000_000,
    CommunityRating: 9.3,
    ProviderIds: { Imdb: 'tt0111161', Tvdb: '12345' },
    ImageTags: { Primary: 'abc123' },
  };

  it('pages until TotalRecordCount is reached and maps every field', async () => {
    const { fn, calls } = fakeFetch([
      { body: { Items: [item, { ...item, Id: 'i2', Name: 'Fight Club' }], TotalRecordCount: 3 } },
      { body: { Items: [{ ...item, Id: 'i3', Name: 'The Green Mile' }], TotalRecordCount: 3 } },
    ]);
    const items = await walkJellyfinItems('http://jf.local:8096', 'api-key', 'folder 1', fn);
    expect(items).toHaveLength(3);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toContain('ParentId=folder%201');
    expect(calls[0]?.url).toContain('Recursive=true');
    expect(calls[0]?.url).toContain('StartIndex=0');
    expect(calls[0]?.url).toContain('Limit=500');
    expect(calls[1]?.url).toContain('StartIndex=2');
    expect(items[0]).toEqual({
      externalId: 'i1',
      title: 'Shawshank',
      sortTitle: 'shawshank',
      contentType: 'movie',
      year: 1994,
      guid: 'imdb://tt0111161',
      thumbKey: 'abc123',
      addedAt: new Date(MS_2020),
      updatedAt: new Date(MS_2020),
      changeKey: expect.stringMatching(/^[0-9a-f]{64}$/),
      details: {
        runTicks: 10_800_000_000,
        communityRating: 9.3,
        providerIds: { Imdb: 'tt0111161', Tvdb: '12345' },
      },
    });
  });

  it('maps the Jellyfin 12.x listing shape: no DateModified, ISO DateCreated (issue #97)', async () => {
    // Verified against a live 12.4: the listing carries no DateModified at
    // all (not requestable), while a requested DateCreated arrives ISO-8601.
    const twelveX = {
      Id: 'x1',
      Name: 'Inside Job S01E01',
      Type: 'Episode',
      ParentIndexNumber: 1,
      IndexNumber: 1,
      SeriesName: 'Inside Job',
      Path: '/data/tv/inside job/inside.job.s01e01.mkv',
      DateCreated: ISO_2022_LIVE,
    };
    const { fn, calls } = fakeFetch([{ body: { Items: [twelveX], TotalRecordCount: 1 } }]);
    const [item] = await walkJellyfinItems('http://jf.local:8096', 'api-key', 'folder-9', fn);
    // ProviderIds is requestable-only on 12.x — the walk must ask for it or
    // details.providerIds never populates (#144 verification finding).
    expect(calls[0]?.url).toContain('Fields=Path,DateCreated,ProviderIds');
    expect(item).toMatchObject({
      externalId: 'x1',
      contentType: 'episode',
      addedAt: new Date('2022-11-21T11:40:14Z'),
      updatedAt: null,
    });
    // The fingerprint is what carries edits on 12.x — it must be present.
    expect(item?.changeKey).toMatch(/^[0-9a-f]{64}$/);
  });

  it('captures episode file paths, numbering and series name (issue #86)', async () => {
    // Real Jellyfin 12.4 returns Path as a single string, and only when the
    // walk requests Fields=Path — listing payloads omit it otherwise (found
    // during live verification of #25 on 2026-12-11).
    const episode = {
      Id: 'e1',
      Name: 'Pilot',
      Type: 'Episode',
      ParentIndexNumber: 1,
      IndexNumber: 1,
      Path: '/data/tv/Breaking Bad S01E01 Pilot.mkv',
      SeriesName: 'Breaking Bad',
      ProviderIds: { Tmdb: '1396', Tvdb: '81189' },
      DateCreated: TICKS_2020,
      DateModified: TICKS_2020,
    };
    const { fn, calls } = fakeFetch([{ body: { Items: [episode], TotalRecordCount: 1 } }]);
    const [item] = await walkJellyfinItems('http://jf.local:8096', 'api-key', 'folder-2', fn);
    expect(calls[0]?.url).toContain('Fields=Path,DateCreated,ProviderIds');
    expect(item).toMatchObject({
      externalId: 'e1',
      contentType: 'episode',
      // Tvdb outranks Tmdb in the guid precedence list.
      guid: 'tvdb://81189',
      details: {
        providerIds: { Tmdb: '1396', Tvdb: '81189' },
        filePath: '/data/tv/Breaking Bad S01E01 Pilot.mkv',
        seasonNumber: 1,
        episodeNumber: 1,
        seriesTitle: 'Breaking Bad',
      },
    });
  });

  it('captures IndexNumberEnd for multi-episode items', async () => {
    const episode = {
      Id: 'e12',
      Name: 'Pilot / Cat',
      Type: 'Episode',
      ParentIndexNumber: 1,
      IndexNumber: 1,
      IndexNumberEnd: 2,
      Path: '/data/tv/Breaking Bad S01E01-E02.mkv',
      SeriesName: 'Breaking Bad',
    };
    const { fn } = fakeFetch([{ body: { Items: [episode], TotalRecordCount: 1 } }]);
    const [item] = await walkJellyfinItems('http://jf.local:8096', 'api-key', 'folder-2', fn);
    expect(item?.details).toMatchObject({
      seasonNumber: 1,
      episodeNumber: 1,
      episodeNumberEnd: 2,
    });
  });

  it('stops on an empty page even when the server overstates the total', async () => {
    const { fn, calls } = fakeFetch([{ body: { Items: [], TotalRecordCount: 999 } }]);
    const items = await walkJellyfinItems('http://jf.local:8096', 'api-key', 'folder-1', fn);
    expect(items).toHaveLength(0);
    expect(calls).toHaveLength(1);
  });

  it('skips items without id or name and keeps guid precedence deterministic', async () => {
    const { fn } = fakeFetch([
      {
        body: {
          Items: [
            { Name: 'No Id' },
            { Id: 'i4' },
            { Id: 'i5', Name: 'Tvdb only', ProviderIds: { Tvdb: 'x', Imdb: '' } },
            { Id: 'i6', Name: 'No providers' },
          ],
          TotalRecordCount: 4,
        },
      },
      // Two of the four mapped away, so the walk advances and the real server
      // answers with an empty page — which must terminate the loop.
      { body: { Items: [], TotalRecordCount: 4 } },
    ]);
    const items = await walkJellyfinItems('http://jf.local:8096', 'api-key', 'folder-1', fn);
    expect(items.map((entry) => entry.externalId)).toEqual(['i5', 'i6']);
    expect(items[0]?.guid).toBe('tvdb://x');
    expect(items[1]?.guid).toBeNull();
    expect(items[1]?.details).toBeNull();
    expect(items[1]?.addedAt).toBeNull();
    expect(items[1]?.contentType).toBe('unknown');
  });
});

describe('refreshJellyfinLibrary (#294)', () => {
  it('POSTs a recursive refresh with both auth headers', async () => {
    // The section's virtual-folder item id is the walk's externalId; the
    // recursive refresh is what a live 12.4 server honors to re-scan the
    // section's files (#294). Jellyfin 12.x needs the Authorization header
    // with device info; older servers use X-Emby-Token — both are sent.
    const { fn, calls } = fakeFetch([{}]);
    await refreshJellyfinLibrary('http://jf.local:8096', 'folder-1', 'api-key', fn);
    // Without the modes Jellyfin adds the file but fetches no metadata, and
    // the import has no provider ids to match on.
    expect(calls[0]?.url).toBe(
      'http://jf.local:8096/Items/folder-1/Refresh?Recursive=true&metadataRefreshMode=Default&imageRefreshMode=Default',
    );
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.headers?.['X-Emby-Token']).toBe('api-key');
    expect(calls[0]?.headers?.['Authorization']).toContain('Token="api-key"');
  });

  it('encodes the section id into the path', async () => {
    const { fn, calls } = fakeFetch([{}]);
    await refreshJellyfinLibrary('http://jf.local:8096', 'folder 1', 'api-key', fn);
    expect(calls[0]?.url).toContain('/Items/folder%201/Refresh?');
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
        refreshJellyfinLibrary('http://jf.local:8096', 'folder-1', 'api-key', fn),
      ).rejects.toMatchObject({ code });
    }
  });
});