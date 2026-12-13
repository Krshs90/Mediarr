import { describe, expect, it } from 'vitest';
import { createTmdbMovieClient, type TmdbFetch, type TmdbFetchResponse } from './tmdb.js';
import { MovieMetadataError } from './types.js';

interface FakeResponseSpec {
  status: number;
  body?: unknown;
  /** Simulate an unparseable body. */
  jsonError?: boolean;
}

function fakeFetch(specs: FakeResponseSpec[]): {
  impl: TmdbFetch;
  urls: string[];
  inits: Array<{ headers?: Record<string, string> } | undefined>;
} {
  const urls: string[] = [];
  const inits: Array<{ headers?: Record<string, string> } | undefined> = [];
  let call = 0;
  const impl: TmdbFetch = async (url, init) => {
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
    } satisfies TmdbFetchResponse;
  };
  return { impl, urls, inits };
}

const SEARCH_BODY = {
  results: [
    {
      id: 603,
      title: 'The Matrix',
      overview: 'A hacker discovers reality.',
      poster_path: '/poster.jpg',
      release_date: '1999-03-31',
    },
    {
      id: 1,
      title: 'Some Movie',
      overview: '',
      poster_path: null,
      release_date: null,
    },
  ],
};

const MOVIE_BODY = {
  id: 603,
  title: 'The Matrix',
  overview: 'A hacker discovers reality.',
  poster_path: '/poster.jpg',
  backdrop_path: '/backdrop.jpg',
  release_date: '1999-03-31',
  runtime: 136,
  genres: [
    { id: 28, name: 'Action' },
    { id: 878, name: 'Science Fiction' },
  ],
  belongs_to_collection: { id: 2344, name: 'The Matrix Collection' },
};

function client(overrides: Partial<Parameters<typeof createTmdbMovieClient>[0]> = {}) {
  return createTmdbMovieClient({
    apiKey: 'test-key',
    now: () => 1_000,
    sleep: async () => undefined,
    minRequestIntervalMs: 0,
    ...overrides,
  });
}

async function expectReason(promise: Promise<unknown>, reason: string): Promise<void> {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof MovieMetadataError && error.reason === reason,
  );
}

describe('createTmdbMovieClient — parsing', () => {
  it('maps search hits, normalizing empty strings to null', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: SEARCH_BODY }]);
    const hits = await client({ fetchImpl: impl }).searchMovies('the matrix');

    // URLSearchParams encodes spaces as '+'; both forms are valid query encoding.
    expect(urls[0]).toBe(
      'https://api.themoviedb.org/3/search/movie?query=the+matrix&page=1&api_key=test-key',
    );
    expect(hits).toEqual([
      {
        tmdbId: 603,
        title: 'The Matrix',
        overview: 'A hacker discovers reality.',
        posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg',
        releaseDate: '1999-03-31',
      },
      {
        tmdbId: 1,
        title: 'Some Movie',
        overview: null,
        posterUrl: null,
        releaseDate: null,
      },
    ]);
  });

  it('maps movie details with runtime, genres and collection', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: MOVIE_BODY }]);
    const movie = await client({ fetchImpl: impl }).getMovie(603);

    expect(urls[0]).toBe('https://api.themoviedb.org/3/movie/603?api_key=test-key');
    expect(movie).toEqual({
      tmdbId: 603,
      title: 'The Matrix',
      overview: 'A hacker discovers reality.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg',
      backdropUrl: 'https://image.tmdb.org/t/p/w500/backdrop.jpg',
      releaseDate: '1999-03-31',
      runtimeMinutes: 136,
      genres: ['Action', 'Science Fiction'],
      collection: { tmdbId: 2344, name: 'The Matrix Collection' },
    });
  });

  it('tolerates a movie without runtime, genres or collection', async () => {
    const { impl } = fakeFetch([
      {
        status: 200,
        body: { id: 5, title: 'Obscure', runtime: null, genres: null, belongs_to_collection: null },
      },
    ]);
    const movie = await client({ fetchImpl: impl }).getMovie(5);
    expect(movie?.runtimeMinutes).toBeNull();
    expect(movie?.genres).toEqual([]);
    expect(movie?.collection).toBeNull();
  });
});

describe('createTmdbMovieClient — error mapping', () => {
  const errorCases: Array<[number, string]> = [
    [401, 'unauthorized'],
    [404, 'not_found'],
    [429, 'rate_limited'],
    [500, 'upstream'],
    [503, 'upstream'],
  ];
  it.each(errorCases)('maps status %i to %s', async (status, reason) => {
    const { impl } = fakeFetch([{ status, body: {} }]);
    await expectReason(client({ fetchImpl: impl }).getMovie(1), reason);
  });

  it('maps an unparseable body and a wrong shape to invalid_response', async () => {
    const badJson = fakeFetch([{ status: 200, jsonError: true }]);
    await expectReason(client({ fetchImpl: badJson.impl }).getMovie(1), 'invalid_response');

    const badShape = fakeFetch([{ status: 200, body: { nope: true } }]);
    await expectReason(client({ fetchImpl: badShape.impl }).getMovie(1), 'invalid_response');
  });

  it('maps thrown fetch errors to timeout / unreachable', async () => {
    const timeout: TmdbFetch = async () => {
      const error = new Error('timed out') as Error & { name: string };
      error.name = 'TimeoutError';
      throw error;
    };
    await expectReason(client({ fetchImpl: timeout }).getMovie(1), 'timeout');

    const offline: TmdbFetch = async () => {
      throw new TypeError('fetch failed');
    };
    await expectReason(client({ fetchImpl: offline }).getMovie(1), 'unreachable');
  });

  it('rejects non-integer ids before any request leaves', async () => {
    const { impl, urls } = fakeFetch([]);
    const provider = client({ fetchImpl: impl });

    await expect(provider.getMovie(1.5)).rejects.toThrow(TypeError);
    await expect(provider.getMovie(-1)).rejects.toThrow(TypeError);
    await expect(provider.getMovie(Number.NaN)).rejects.toThrow(TypeError);
    expect(urls).toHaveLength(0);
  });

  it('sends a v3 key as the api_key query parameter, not a header', async () => {
    const { impl, urls, inits } = fakeFetch([{ status: 200, body: MOVIE_BODY }]);
    await client({ fetchImpl: impl, apiKey: 'v3key123' }).getMovie(603);

    expect(urls[0]).toContain('api_key=v3key123');
    expect(inits[0]?.headers?.authorization).toBeUndefined();
  });

  it('sends a v4 read token (JWT) as a bearer header, without the query param', async () => {
    const { impl, urls, inits } = fakeFetch([{ status: 200, body: MOVIE_BODY }]);
    // Real v4 read tokens are JWTs whose first segment starts with "eyJ".
    const jwt = `eyJ${btoa('{"alg":"HS256"}')}.payload.sig`;
    await client({ fetchImpl: impl, apiKey: jwt }).getMovie(603);

    expect(urls[0]).not.toContain('api_key');
    expect(inits[0]?.headers?.authorization).toBe(`Bearer ${jwt}`);
  });

  it('never leaks the API key or upstream body into error messages', async () => {
    const { impl } = fakeFetch([{ status: 401, body: { status_message: 'invalid key secret-key' } }]);
    await client({ fetchImpl: impl })
      .getMovie(1)
      .catch((error: unknown) => {
        expect((error as Error).message).not.toContain('secret-key');
        expect((error as Error).message).toBe('movie metadata provider failure: unauthorized');
      });
  });
});

describe('createTmdbMovieClient — caching + throttling', () => {
  it('serves repeated lookups from cache until the TTL expires', async () => {
    let time = 0;
    const { impl, urls } = fakeFetch([
      { status: 200, body: MOVIE_BODY },
      { status: 200, body: { ...MOVIE_BODY, title: 'Changed' } },
    ]);
    const provider = client({
      fetchImpl: impl,
      now: () => time,
      cacheTtlMs: 1_000,
      minRequestIntervalMs: 0,
    });

    const first = await provider.getMovie(603);
    const cached = await provider.getMovie(603);
    expect(cached).toEqual(first);
    expect(urls).toHaveLength(1);

    time = 1_001; // TTL expired
    const refreshed = await provider.getMovie(603);
    expect(refreshed?.title).toBe('Changed');
    expect(urls).toHaveLength(2);
  });

  it('does not cache failures', async () => {
    const { impl, urls } = fakeFetch([
      { status: 500, body: {} },
      { status: 200, body: MOVIE_BODY },
    ]);
    const provider = client({ fetchImpl: impl, minRequestIntervalMs: 0 });

    await expectReason(provider.getMovie(603), 'upstream');
    const ok = await provider.getMovie(603);
    expect(ok?.title).toBe('The Matrix');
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
      minRequestIntervalMs: 250,
      sleep: async (ms) => {
        slept.push(ms);
        time += ms;
      },
    });

    await provider.searchMovies('a');
    expect(slept).toHaveLength(0); // first request is immediate
    await provider.searchMovies('b');
    expect(slept).toEqual([250]);
  });
});