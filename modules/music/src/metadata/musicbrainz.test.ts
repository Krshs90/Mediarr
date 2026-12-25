import { describe, expect, it } from 'vitest';
import {
  createMusicBrainzClient,
  type MusicBrainzFetch,
  type MusicBrainzFetchResponse,
} from './musicbrainz.js';
import { MusicMetadataError } from './types.js';

interface FakeResponseSpec {
  status: number;
  body?: unknown;
  /** Simulate an unparseable body. */
  jsonError?: boolean;
}

function fakeFetch(specs: FakeResponseSpec[]): {
  impl: MusicBrainzFetch;
  urls: string[];
  inits: Array<{ headers?: Record<string, string> } | undefined>;
} {
  const urls: string[] = [];
  const inits: Array<{ headers?: Record<string, string> } | undefined> = [];
  let call = 0;
  const impl: MusicBrainzFetch = async (url, init) => {
    urls.push(url);
    inits.push(init);
    const spec = specs[Math.min(call, specs.length - 1)] ?? { status: 200, body: {} };
    call += 1;
    return {
      status: spec.status,
      json: async () => {
        if (spec.jsonError) throw new SyntaxError('not json');
        return spec.body;
      },
    } satisfies MusicBrainzFetchResponse;
  };
  return { impl, urls, inits };
}

const ARTIST_MBID = 'b10bbbfc-cf9e-42e4-be9e-49eafdd54694';
const GROUP_MBID = 'f705d323-0008-45e0-b631-f41f3e7189de';
const RELEASE_MBID = '4d5b1d6f-9d3a-4d31-8d5e-31a5b8f0c2b1';

const SEARCH_BODY = {
  created: 'x',
  count: 2,
  offset: 0,
  artists: [
    {
      id: ARTIST_MBID,
      name: 'The Beatels',
      'sort-name': 'Beatels, The',
      disambiguation: '',
      score: 88,
    },
    { id: 'f31b6a5a-8d5f-4c56-8f9a-3f2a1c0d4e5f', name: 'Some Artist', score: null },
  ],
};

const ARTIST_BODY = {
  id: ARTIST_MBID,
  name: 'The Beatels',
  'sort-name': 'Beatels, The',
  disambiguation: null,
  type: 'Group',
  country: 'GB',
  'life-span': { begin: '1990', end: null, ended: false },
  'release-groups': [
    { id: GROUP_MBID, title: 'Some Album', disambiguation: '' },
    { id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d', title: 'Other Album' },
  ],
};

const GROUP_BODY = {
  id: GROUP_MBID,
  title: 'Some Album',
  disambiguation: null,
  'first-release-date': '1991-05-14',
  releases: [
    {
      id: RELEASE_MBID,
      title: 'Some Album',
      date: '1991-05-14',
      country: 'GB',
      disambiguation: 'mono, 1st press',
    },
    { id: 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e', title: 'Some Album', date: null, country: null },
  ],
};

const CASA_FRONT_BODY = {
  'release-group': GROUP_MBID,
  images: [
    {
      id: 1,
      types: ['Back'],
      thumbnails: {
        small: 'https://archive.example/back-250.jpg',
        large: 'https://archive.example/back-500.jpg',
      },
    },
    {
      id: 2,
      types: ['Front'],
      thumbnails: {
        small: 'https://archive.example/front-250.jpg',
        large: 'https://archive.example/front-500.jpg',
      },
    },
  ],
};

// Live-verified shape: under inc=recordings each media entry's key is
// `tracks`; a track's own `id` is the TRACK MBID while the RECORDING MBID
// (and often the length) lives under `recording`.
const RELEASE_BODY = {
  id: RELEASE_MBID,
  title: 'Some Album',
  date: '1991-05-14',
  country: 'GB',
  media: [
    {
      position: 1,
      tracks: [
        {
          id: 'e4f5a6b7-c8d9-4e0f-1a2b-3c4d5e6f7a8b',
          title: 'Track One',
          position: 1,
          length: null,
          recording: { id: 'c3d4e5f6-a7b8-4c9d-0e1f-2a3b4c5d6e7f', length: 240000 },
          'artist-credit': [{ name: 'The Beatels' }],
        },
        { id: null, title: '', position: null, length: '180000' },
      ],
    },
  ],
};

function client(overrides: Partial<Parameters<typeof createMusicBrainzClient>[0]> = {}) {
  return createMusicBrainzClient({
    now: () => 1_000,
    sleep: async () => undefined,
    minRequestIntervalMs: 0,
    ...overrides,
  });
}

async function expectReason(promise: Promise<unknown>, reason: string): Promise<void> {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof MusicMetadataError && error.reason === reason,
  );
}

describe('createMusicBrainzClient — parsing', () => {
  it('phrase-quotes the search query and maps hits, normalizing blanks to null', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: SEARCH_BODY }]);
    const hits = await client({ fetchImpl: impl }).searchArtists('the beatels');

    expect(urls[0]).toBe(
      `https://musicbrainz.org/ws/2/artist?fmt=json&query=%22the+beatels%22`,
    );
    expect(hits).toEqual([
      { artistMbid: ARTIST_MBID, name: 'The Beatels', disambiguation: null, score: 88 },
      {
        artistMbid: 'f31b6a5a-8d5f-4c56-8f9a-3f2a1c0d4e5f',
        name: 'Some Artist',
        disambiguation: null,
        score: null,
      },
    ]);
  });

  it('escapes quotes and backslashes inside the search phrase', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: { artists: [] } }]);
    await client({ fetchImpl: impl }).searchArtists('he said "go" \\ fine');

    expect(urls[0]).toContain('query=%22he+said+%5C%22go%5C%22+%5C%5C+fine%22');
  });

  it('answers an empty search without artists', async () => {
    const { impl } = fakeFetch([{ status: 200, body: {} }]);
    await expect(client({ fetchImpl: impl }).searchArtists('nobody')).resolves.toEqual([]);
  });

  it('maps artist details with life-span and release groups', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: ARTIST_BODY }]);
    const artist = await client({ fetchImpl: impl }).getArtist(ARTIST_MBID);

    expect(urls[0]).toBe(
      `https://musicbrainz.org/ws/2/artist/${ARTIST_MBID}?fmt=json&inc=release-groups`,
    );
    expect(artist).toEqual({
      artistMbid: ARTIST_MBID,
      name: 'The Beatels',
      sortName: 'Beatels, The',
      disambiguation: null,
      type: 'Group',
      country: 'GB',
      beginDate: '1990',
      releases: [
        { releaseGroupId: GROUP_MBID, title: 'Some Album', disambiguation: null },
        {
          releaseGroupId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
          title: 'Other Album',
          disambiguation: null,
        },
      ],
    });
  });

  it('tolerates an artist without life-span, type or release groups', async () => {
    const { impl } = fakeFetch([
      { status: 200, body: { id: ARTIST_MBID, name: 'Obscure' } },
    ]);
    const artist = await client({ fetchImpl: impl }).getArtist(ARTIST_MBID);
    expect(artist?.sortName).toBeNull();
    expect(artist?.beginDate).toBeNull();
    expect(artist?.type).toBeNull();
    expect(artist?.releases).toEqual([]);
  });

  it('lowercases an upper-case MBID in the request path', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: ARTIST_BODY }]);
    await client({ fetchImpl: impl }).getArtist(ARTIST_MBID.toUpperCase());
    expect(urls[0]).toContain(`/artist/${ARTIST_MBID}?`);
  });

  it('maps album details, picking the Front cover over the Back', async () => {
    const { impl, urls } = fakeFetch([
      { status: 200, body: GROUP_BODY },
      { status: 200, body: CASA_FRONT_BODY },
    ]);
    const album = await client({ fetchImpl: impl }).getAlbum(GROUP_MBID);

    expect(urls[0]).toBe(
      `https://musicbrainz.org/ws/2/release-group/${GROUP_MBID}?fmt=json&inc=releases`,
    );
    expect(urls[1]).toBe(`https://coverartarchive.org/release-group/${GROUP_MBID}`);
    expect(album).toEqual({
      releaseGroupId: GROUP_MBID,
      title: 'Some Album',
      disambiguation: null,
      firstReleaseYear: 1991,
      coverArtUrl: 'https://archive.example/front-500.jpg',
      releases: [
        {
          releaseMbid: RELEASE_MBID,
          title: 'Some Album',
          disambiguation: 'mono, 1st press',
          date: '1991-05-14',
          country: 'GB',
        },
        {
          releaseMbid: 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e',
          title: 'Some Album',
          disambiguation: null,
          date: null,
          country: null,
        },
      ],
    });
  });

  it('falls back to the small (250px) thumbnail when large is absent', async () => {
    const { impl } = fakeFetch([
      { status: 200, body: GROUP_BODY },
      {
        status: 200,
        body: {
          images: [
            { types: ['Front'], thumbnails: { small: 'https://archive.example/front-250.jpg' } },
          ],
        },
      },
    ]);
    const album = await client({ fetchImpl: impl }).getAlbum(GROUP_MBID);
    expect(album?.coverArtUrl).toBe('https://archive.example/front-250.jpg');
  });

  it('degrades cover art to null on a CASA 404, an outage or a frontless manifest', async () => {
    for (const casaSpec of [
      { status: 404, body: {} },
      { status: 500, body: {} },
      { status: 200, body: { images: [{ types: ['Back'], thumbnails: {} }] } },
      { status: 200, jsonError: true },
    ]) {
      const { impl } = fakeFetch([{ status: 200, body: GROUP_BODY }, casaSpec]);
      const album = await client({ fetchImpl: impl }).getAlbum(GROUP_MBID);
      expect(album?.coverArtUrl).toBeNull();
      // The MB data still answers — cover art is best-effort only.
      expect(album?.title).toBe('Some Album');
    }
  });

  it('parses firstReleaseYear from first-release-date and leaves it null when absent', async () => {
    const { impl } = fakeFetch([
      {
        status: 200,
        body: { id: GROUP_MBID, title: 'T', 'first-release-date': '1987', releases: null },
      },
      { status: 404, body: {} },
    ]);
    const album = await client({ fetchImpl: impl }).getAlbum(GROUP_MBID);
    expect(album?.firstReleaseYear).toBe(1987);

    const plain = fakeFetch([
      { status: 200, body: { id: GROUP_MBID, title: 'T' } },
      { status: 404, body: {} },
    ]);
    const noYear = await client({ fetchImpl: plain.impl }).getAlbum(GROUP_MBID);
    expect(noYear?.firstReleaseYear).toBeNull();
  });

  it('maps release details with media, tracks and credited artists', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: RELEASE_BODY }]);
    const release = await client({ fetchImpl: impl }).getRelease(RELEASE_MBID);

    expect(urls[0]).toBe(
      `https://musicbrainz.org/ws/2/release/${RELEASE_MBID}?fmt=json&inc=recordings`,
    );
    expect(release).toEqual({
      releaseMbid: RELEASE_MBID,
      title: 'Some Album',
      date: '1991-05-14',
      country: 'GB',
      media: [
        {
          position: 1,
          tracks: [
            {
              // The RECORDING's MBID — never the track's own id.
              recordingMbid: 'c3d4e5f6-a7b8-4c9d-0e1f-2a3b4c5d6e7f',
              title: 'Track One',
              position: 1,
              // Track length null → the nested recording's length is used.
              durationMs: 240000,
              artistCredit: 'The Beatels',
            },
            {
              recordingMbid: null,
              title: '',
              position: null,
              // MB sends some lengths as strings; they normalize to ints.
              durationMs: 180000,
              artistCredit: null,
            },
          ],
        },
      ],
    });
  });

  it('tolerates a release without media', async () => {
    const { impl } = fakeFetch([
      { status: 200, body: { id: RELEASE_MBID, title: 'T' } },
    ]);
    const release = await client({ fetchImpl: impl }).getRelease(RELEASE_MBID);
    expect(release?.media).toEqual([]);
  });
});

describe('createMusicBrainzClient — error mapping', () => {
  const errorCases: Array<[number, string]> = [
    [404, 'not_found'],
    // MusicBrainz signals rate limiting with 503 (+ Retry-After), not 429.
    [429, 'rate_limited'],
    [503, 'rate_limited'],
    [500, 'upstream'],
  ];
  it.each(errorCases)('maps status %i to %s', async (status, reason) => {
    const { impl } = fakeFetch([{ status, body: {} }]);
    await expectReason(client({ fetchImpl: impl }).getArtist(ARTIST_MBID), reason);
  });

  it('maps an unparseable body, a wrong shape and an MB error body to invalid_response', async () => {
    const badJson = fakeFetch([{ status: 200, jsonError: true }]);
    await expectReason(client({ fetchImpl: badJson.impl }).getArtist(ARTIST_MBID), 'invalid_response');

    const badShape = fakeFetch([{ status: 200, body: { nope: true } }]);
    await expectReason(client({ fetchImpl: badShape.impl }).getArtist(ARTIST_MBID), 'invalid_response');

    const mbError = fakeFetch([{ status: 200, body: { error: 'query too long secret-detail' } }]);
    await expectReason(client({ fetchImpl: mbError.impl }).getArtist(ARTIST_MBID), 'invalid_response');
  });

  it('maps thrown fetch errors to timeout / unreachable', async () => {
    const timeout: MusicBrainzFetch = async () => {
      const error = new Error('timed out') as Error & { name: string };
      error.name = 'TimeoutError';
      throw error;
    };
    await expectReason(client({ fetchImpl: timeout }).getArtist(ARTIST_MBID), 'timeout');

    const offline: MusicBrainzFetch = async () => {
      throw new TypeError('fetch failed');
    };
    await expectReason(client({ fetchImpl: offline }).getArtist(ARTIST_MBID), 'unreachable');
  });

  it('rejects malformed MBIDs before any request leaves', async () => {
    const { impl, urls } = fakeFetch([]);
    const provider = client({ fetchImpl: impl });

    for (const bad of ['not-a-uuid', `${ARTIST_MBID}x`, '']) {
      await expect(provider.getArtist(bad)).rejects.toThrow(TypeError);
      await expect(provider.getAlbum(bad)).rejects.toThrow(TypeError);
      await expect(provider.getRelease(bad)).rejects.toThrow(TypeError);
    }
    expect(urls).toHaveLength(0);
  });

  it('sends the descriptive User-Agent and accept header on every call', async () => {
    const { impl, inits } = fakeFetch([
      { status: 200, body: GROUP_BODY },
      { status: 404, body: {} },
    ]);
    await client({ fetchImpl: impl, userAgent: 'TestApp/1 (https://example.test)' }).getAlbum(GROUP_MBID);

    for (const init of inits) {
      expect(init?.headers?.['user-agent']).toBe('TestApp/1 (https://example.test)');
      expect(init?.headers?.accept).toBe('application/json');
    }
  });

  it('never leaks upstream bodies or query text into error messages', async () => {
    const { impl } = fakeFetch([
      { status: 500, body: { error: 'internal detail secret-abc' } },
    ]);
    await client({ fetchImpl: impl })
      .getArtist(ARTIST_MBID)
      .catch((error: unknown) => {
        expect((error as Error).message).not.toContain('secret-abc');
        expect((error as Error).message).toBe('music metadata provider failure: upstream');
      });
  });
});

describe('createMusicBrainzClient — caching + throttling', () => {
  it('serves repeated lookups from cache until the TTL expires', async () => {
    let time = 0;
    const { impl, urls } = fakeFetch([
      { status: 200, body: ARTIST_BODY },
      { status: 200, body: { ...ARTIST_BODY, name: 'Changed' } },
    ]);
    const provider = client({
      fetchImpl: impl,
      now: () => time,
      cacheTtlMs: 1_000,
      minRequestIntervalMs: 0,
    });

    const first = await provider.getArtist(ARTIST_MBID);
    const cached = await provider.getArtist(ARTIST_MBID);
    expect(cached).toEqual(first);
    expect(urls).toHaveLength(1);

    time = 1_001; // TTL expired
    const refreshed = await provider.getArtist(ARTIST_MBID);
    expect(refreshed?.name).toBe('Changed');
    expect(urls).toHaveLength(2);
  });

  it('caches a "no art" CASA outcome too', async () => {
    const { impl, urls } = fakeFetch([
      { status: 200, body: GROUP_BODY },
      { status: 404, body: {} },
    ]);
    const provider = client({ fetchImpl: impl, minRequestIntervalMs: 0 });

    await provider.getAlbum(GROUP_MBID);
    await provider.getAlbum(GROUP_MBID);
    expect(urls).toHaveLength(2); // one MB + one CASA, not re-fetched
  });

  it('does not cache failures', async () => {
    const { impl, urls } = fakeFetch([
      { status: 500, body: {} },
      { status: 200, body: ARTIST_BODY },
    ]);
    const provider = client({ fetchImpl: impl, minRequestIntervalMs: 0 });

    await expectReason(provider.getArtist(ARTIST_MBID), 'upstream');
    const ok = await provider.getArtist(ARTIST_MBID);
    expect(ok?.name).toBe('The Beatels');
    expect(urls).toHaveLength(2);
  });

  it('throttles requests to the minimum interval', async () => {
    let time = 0;
    const slept: number[] = [];
    const { impl } = fakeFetch([
      { status: 200, body: SEARCH_BODY },
      { status: 200, body: SEARCH_BODY },
    ]);
    const provider = client({
      fetchImpl: impl,
      now: () => time,
      minRequestIntervalMs: 1_100,
      sleep: async (ms) => {
        slept.push(ms);
        time += ms;
      },
    });

    await provider.searchArtists('a');
    expect(slept).toHaveLength(0); // first request is immediate
    await provider.searchArtists('b');
    expect(slept).toEqual([1_100]);
  });

  it('spaces parallel requests by the minimum interval (#299)', async () => {
    let time = 0;
    const slept: number[] = [];
    const starts: number[] = [];
    const provider = client({
      fetchImpl: async () => {
        starts.push(time);
        return {
          status: 200,
          json: async () => SEARCH_BODY,
        } satisfies MusicBrainzFetchResponse;
      },
      now: () => time,
      minRequestIntervalMs: 1_100,
      sleep: async (ms) => {
        slept.push(ms);
        // Yield a macrotask (like real setTimeout) so the preceding fetch starts
        // before the fake clock advances.
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        time += ms;
      },
    });

    await Promise.all([
      provider.searchArtists('a'),
      provider.searchArtists('b'),
      provider.searchArtists('c'),
    ]);

    expect(slept).toEqual([1_100, 1_100]);
    expect(starts).toEqual([0, 1_100, 2_200]);
  });

  it('shares one upstream request between identical parallel lookups', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: SEARCH_BODY }]);
    const slept: number[] = [];
    const provider = client({
      fetchImpl: impl,
      minRequestIntervalMs: 1_100,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });

    const results = await Promise.all(Array.from({ length: 10 }, () => provider.searchArtists('a')));

    expect(urls).toHaveLength(1);
    expect(slept).toHaveLength(0);
    for (const result of results) expect(result).toEqual(results[0]);
  });

  it('shares a failure with parallel callers but retries it afterwards', async () => {
    const { impl, urls } = fakeFetch([
      { status: 500, body: {} },
      { status: 200, body: SEARCH_BODY },
    ]);
    const provider = client({ fetchImpl: impl });

    await Promise.all([
      expectReason(provider.searchArtists('a'), 'upstream'),
      expectReason(provider.searchArtists('a'), 'upstream'),
    ]);
    expect(urls).toHaveLength(1);

    await expect(provider.searchArtists('a')).resolves.toBeDefined();
    expect(urls).toHaveLength(2);
  });

  it('rejects a burst beyond the queue limit instead of queueing past the timeout', async () => {
    let time = 0;
    const starts: number[] = [];
    const provider = client({
      fetchImpl: async () => {
        starts.push(time);
        return { status: 200, json: async () => SEARCH_BODY };
      },
      now: () => time,
      minRequestIntervalMs: 1_100,
      sleep: async (ms) => {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        time += ms;
      },
    });

    const results = await Promise.allSettled(
      Array.from({ length: 60 }, (_, index) => provider.searchArtists(`artist ${index}`)),
    );

    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(60 - starts.length);
    expect(rejected.length).toBeGreaterThan(0);
    for (const { reason } of rejected) {
      expect(reason).toBeInstanceOf(MusicMetadataError);
      expect((reason as MusicMetadataError).reason).toBe('rate_limited');
    }
    // Every accepted request starts within the default 10 s fetch timeout.
    expect(Math.max(...starts)).toBeLessThan(10_000);

    // The queue drains, so later lookups are accepted again.
    await expect(provider.searchArtists('later')).resolves.toBeDefined();
  });

  it('does not cache a cover lookup that was refused by a full queue', async () => {
    let openGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    let searches: Array<Promise<unknown>> = [];
    const provider = client({
      fetchImpl: async (url) => {
        if (url.includes('/ws/2/release-group/')) {
          // Fill the queue before getAlbum asks for its cover.
          searches = Array.from({ length: 8 }, (_, index) =>
            provider.searchArtists(`artist ${index}`),
          );
          return { status: 200, json: async () => GROUP_BODY };
        }
        const body = url.includes('coverartarchive.org') ? CASA_FRONT_BODY : SEARCH_BODY;
        return { status: 200, json: async () => body };
      },
      minRequestIntervalMs: 1_100,
      sleep: () => gate,
    });

    const refused = await provider.getAlbum(GROUP_MBID);
    expect(refused?.coverArtUrl).toBeNull();

    openGate();
    await Promise.all(searches);
    const retried = await provider.getAlbum(GROUP_MBID);
    expect(retried?.coverArtUrl).toBe('https://archive.example/front-500.jpg');
  });
});
