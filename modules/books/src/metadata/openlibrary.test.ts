import { describe, expect, it } from 'vitest';
import {
  createOpenLibraryClient,
  type OpenLibraryFetch,
  type OpenLibraryFetchResponse,
} from './openlibrary.js';
import { BooksMetadataError } from './types.js';

interface FakeResponseSpec {
  status: number;
  body?: unknown;
  /** Simulate an unparseable body. */
  jsonError?: boolean;
}

function fakeFetch(specs: FakeResponseSpec[]): {
  impl: OpenLibraryFetch;
  urls: string[];
  inits: Array<{ headers?: Record<string, string> } | undefined>;
} {
  const urls: string[] = [];
  const inits: Array<{ headers?: Record<string, string> } | undefined> = [];
  let call = 0;
  const impl: OpenLibraryFetch = async (url, init) => {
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
    } satisfies OpenLibraryFetchResponse;
  };
  return { impl, urls, inits };
}

const COVER_HOST = 'https://covers.openlibrary.org';

// Live-verified shapes (2026-12-16, issue #43): search docs carry bare
// OLIDs in author_key and `/works/` or `/books/` in key; the author
// bibliography answers with `entries`; work records nest the author
// reference while edition records carry it flat.
const SEARCH_BODY = {
  numFound: 3,
  docs: [
    {
      key: '/works/OL27482W',
      title: 'The Hobbit',
      author_name: ['J.R.R. Tolkien'],
      first_publish_year: 1937,
      cover_i: 14627509,
    },
    {
      key: '/books/OL33891995M',
      title: 'The Hobbit',
      author_name: ['J.R.R. Tolkien'],
      first_publish_year: 2012,
    },
    { key: '/authors/OL26320A', name: 'J.R.R. Tolkien' },
    { key: '/works/OL219602W' },
  ],
};

const AUTHOR_BODY = {
  key: '/authors/OL26320A',
  name: 'J.R.R. Tolkien',
  personal_name: 'J. R. R. Tolkien',
  alternate_names: ['John Ronald Reuel Tolkien', ''],
  birth_date: '3 January 1892',
  death_date: '2 September 1973',
};

const AUTHOR_WORKS_BODY = {
  size: 2,
  entries: [
    { key: '/works/OL27448W', title: 'The Lord of the Rings', covers: [255844] },
    { key: '/works/OL27482W', title: 'The Hobbit' },
  ],
};

const WORK_BODY = {
  key: '/works/OL27482W',
  title: 'The Hobbit',
  first_publish_date: 'January 1938',
  covers: [14627509],
  authors: [{ author: { key: '/authors/OL26320A' }, type: { key: '/type/author_role' } }],
};

const EDITION_BODY = {
  key: '/books/OL33891995M',
  title: 'The Hobbit',
  publish_date: '2012',
  publishers: ['Mariner Books'],
  isbn_10: ['054792822X'],
  isbn_13: ['9780547928227'],
  covers: [12003329],
  works: [{ key: '/works/OL27482W' }],
  authors: [{ key: '/authors/OL26320A' }],
};

function client(overrides: Partial<Parameters<typeof createOpenLibraryClient>[0]> = {}) {
  return createOpenLibraryClient({
    now: () => 1_000,
    sleep: async () => undefined,
    minRequestIntervalMs: 0,
    ...overrides,
  });
}

async function expectReason(promise: Promise<unknown>, reason: string): Promise<void> {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof BooksMetadataError && error.reason === reason,
  );
}

describe('createOpenLibraryClient — parsing', () => {
  it('maps work and edition search hits, skipping non-navigable docs', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: SEARCH_BODY }]);
    const hits = await client({ fetchImpl: impl }).searchBooks('the hobbit');

    expect(urls[0]).toContain('openlibrary.org/search.json');
    expect(urls[0]).toContain('q=the+hobbit');
    expect(hits).toEqual([
      {
        workKey: 'OL27482W',
        editionKey: null,
        title: 'The Hobbit',
        authorNames: ['J.R.R. Tolkien'],
        firstPublishYear: 1937,
        coverImageUrl: `${COVER_HOST}/b/id/14627509-L.jpg`,
      },
      {
        workKey: null,
        editionKey: 'OL33891995M',
        title: 'The Hobbit',
        authorNames: ['J.R.R. Tolkien'],
        firstPublishYear: 2012,
        coverImageUrl: null,
      },
      // The titleless work survives with blanks — never invented; the
      // author doc is dropped (not navigable in this flow).
      {
        workKey: 'OL219602W',
        editionKey: null,
        title: '',
        authorNames: [],
        firstPublishYear: null,
        coverImageUrl: null,
      },
    ]);
  });

  it('switches ISBN-shaped queries to the isbn: qualifier', async () => {
    const cases: Array<[string, string]> = [
      ['978-0 547 928 227', 'isbn:9780547928227'],
      ['054792822x', 'isbn:054792822X'],
      ['the hobbit', 'the hobbit'],
    ];
    for (const [query, expected] of cases) {
      const { impl, urls } = fakeFetch([{ status: 200, body: { docs: [] } }]);
      await client({ fetchImpl: impl }).searchBooks(query);
      expect(new URL(urls[0] as string).searchParams.get('q')).toBe(expected);
    }
  });

  it('answers an empty search without docs', async () => {
    const { impl } = fakeFetch([{ status: 200, body: {} }]);
    await expect(client({ fetchImpl: impl }).searchBooks('nothing')).resolves.toEqual([]);
  });

  it('maps author details and bibliography entries', async () => {
    const { impl, urls } = fakeFetch([
      { status: 200, body: AUTHOR_BODY },
      { status: 200, body: AUTHOR_WORKS_BODY },
    ]);
    const author = await client({ fetchImpl: impl }).getAuthor('OL26320A');

    expect(urls[0]).toBe('https://openlibrary.org/authors/OL26320A.json');
    expect(new URL(urls[1] as string).pathname).toBe('/authors/OL26320A/works.json');
    expect(new URL(urls[1] as string).searchParams.get('limit')).toBe('100');
    expect(author).toEqual({
      authorKey: 'OL26320A',
      name: 'J.R.R. Tolkien',
      personalName: 'J. R. R. Tolkien',
      // Blank alternate names drop out; dates pass through as stored.
      alternateNames: ['John Ronald Reuel Tolkien'],
      birthDate: '3 January 1892',
      deathDate: '2 September 1973',
      works: [
        {
          workKey: 'OL27448W',
          title: 'The Lord of the Rings',
          coverImageUrl: `${COVER_HOST}/b/id/255844-L.jpg`,
        },
        { workKey: 'OL27482W', title: 'The Hobbit', coverImageUrl: null },
      ],
    });
  });

  it('tolerates an author without alternate names or dates', async () => {
    const { impl } = fakeFetch([
      { status: 200, body: { key: '/authors/OL1A', name: 'Some Author' } },
      { status: 200, body: { size: 0 } },
    ]);
    await expect(client({ fetchImpl: impl }).getAuthor('OL1A')).resolves.toEqual({
      authorKey: 'OL1A',
      name: 'Some Author',
      personalName: null,
      alternateNames: [],
      birthDate: null,
      deathDate: null,
      works: [],
    });
  });

  it('maps work details, parsing the free-form publish date to a year', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: WORK_BODY }]);
    const work = await client({ fetchImpl: impl }).getWork('OL27482W');

    expect(urls[0]).toBe('https://openlibrary.org/works/OL27482W.json');
    expect(work).toEqual({
      workKey: 'OL27482W',
      title: 'The Hobbit',
      firstPublishYear: 1938,
      coverImageUrl: `${COVER_HOST}/b/id/14627509-L.jpg`,
      // The nested author reference flattens to a bare key.
      authors: [{ authorKey: 'OL26320A' }],
    });
  });

  it('tolerates a work without authors, covers or a publish date', async () => {
    const { impl } = fakeFetch([
      { status: 200, body: { key: '/works/OL2W', title: 'Some Work' } },
    ]);
    await expect(client({ fetchImpl: impl }).getWork('OL2W')).resolves.toEqual({
      workKey: 'OL2W',
      title: 'Some Work',
      firstPublishYear: null,
      coverImageUrl: null,
      authors: [],
    });
  });

  it('maps edition details with ISBNs, publishers and the work link', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: EDITION_BODY }]);
    const edition = await client({ fetchImpl: impl }).getEdition('OL33891995M');

    expect(urls[0]).toBe('https://openlibrary.org/books/OL33891995M.json');
    expect(edition).toEqual({
      editionKey: 'OL33891995M',
      title: 'The Hobbit',
      // Free-form as stored — never normalized.
      publishDate: '2012',
      publishers: ['Mariner Books'],
      isbn10: ['054792822X'],
      isbn13: ['9780547928227'],
      coverImageUrl: `${COVER_HOST}/b/id/12003329-L.jpg`,
      workKey: 'OL27482W',
      // Edition records carry the author reference flat.
      authors: [{ authorKey: 'OL26320A' }],
    });
  });

  it('tolerates an edition without ISBNs, covers or a work link', async () => {
    const { impl } = fakeFetch([
      { status: 200, body: { key: '/books/OL3M', title: 'Some Edition' } },
    ]);
    await expect(client({ fetchImpl: impl }).getEdition('OL3M')).resolves.toEqual({
      editionKey: 'OL3M',
      title: 'Some Edition',
      publishDate: null,
      publishers: [],
      isbn10: [],
      isbn13: [],
      coverImageUrl: null,
      workKey: null,
      authors: [],
    });
  });

  it('rejects a wrong-type OLID before any request leaves', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: {} }]);
    const provider = client({ fetchImpl: impl });
    // A work key is not an author key, and so on — the suffix must match.
    await expect(provider.getAuthor('OL27482W')).rejects.toThrow(TypeError);
    await expect(provider.getWork('OL26320A')).rejects.toThrow(TypeError);
    await expect(provider.getEdition('OL26320A')).rejects.toThrow(TypeError);
    await expect(provider.getAuthor('ol26320a')).rejects.toThrow(TypeError);
    expect(urls).toHaveLength(0);
  });

  it('sends the descriptive User-Agent and accept header on every call', async () => {
    const { impl, inits } = fakeFetch([
      { status: 200, body: AUTHOR_BODY },
      { status: 200, body: { size: 0 } },
    ]);
    await client({ fetchImpl: impl }).getAuthor('OL26320A');
    for (const init of inits) {
      expect(init?.headers?.['user-agent']).toBe(
        'Mediarr (https://github.com/brandenk514/Mediarr)',
      );
      expect(init?.headers?.accept).toBe('application/json');
    }
  });

  it('never leaks upstream bodies or query text into error messages', async () => {
    const { impl } = fakeFetch([{ status: 500, body: { error: 'SECRET UPSTREAM TEXT' } }]);
    const provider = client({ fetchImpl: impl });
    const error = await provider.searchBooks('private query').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BooksMetadataError);
    expect((error as Error).message).toBe('books metadata provider failure: upstream');
    expect((error as Error).message).not.toContain('SECRET');
    expect((error as Error).message).not.toContain('private query');
  });
});

describe('createOpenLibraryClient — error mapping', () => {
  it('maps 404, 429, 503 and 5xx to static reasons', async () => {
    for (const [status, reason] of [
      [404, 'not_found'],
      [429, 'rate_limited'],
      [503, 'rate_limited'],
      [500, 'upstream'],
    ] as const) {
      const { impl } = fakeFetch([{ status, body: {} }]);
      await expectReason(client({ fetchImpl: impl }).getWork('OL1W'), reason);
    }
  });

  it('maps an unparseable body, a wrong shape and an OL error body to invalid_response', async () => {
    const { impl } = fakeFetch([{ status: 200, jsonError: true }]);
    await expectReason(client({ fetchImpl: impl }).getWork('OL1W'), 'invalid_response');

    const wrongShape = fakeFetch([{ status: 200, body: { nope: true } }]);
    await expectReason(client({ fetchImpl: wrongShape.impl }).getWork('OL1W'), 'invalid_response');

    const errorBody = fakeFetch([{ status: 200, body: { error: 'bad query' } }]);
    await expectReason(client({ fetchImpl: errorBody.impl }).getWork('OL1W'), 'invalid_response');
  });

  it('maps thrown fetch errors to timeout / unreachable', async () => {
    const timeoutImpl: OpenLibraryFetch = async () => {
      const error = new Error('timed out');
      error.name = 'TimeoutError';
      throw error;
    };
    await expectReason(client({ fetchImpl: timeoutImpl }).getWork('OL1W'), 'timeout');

    const unreachableImpl: OpenLibraryFetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    await expectReason(client({ fetchImpl: unreachableImpl }).getWork('OL1W'), 'unreachable');
  });
});

describe('createOpenLibraryClient — caching + throttling', () => {
  it('serves repeated lookups from cache until the TTL expires', async () => {
    let currentTime = 1_000;
    const { impl, urls } = fakeFetch([{ status: 200, body: WORK_BODY }]);
    const provider = client({
      fetchImpl: impl,
      now: () => currentTime,
      cacheTtlMs: 60_000,
    });

    await provider.getWork('OL27482W');
    await provider.getWork('OL27482W');
    expect(urls).toHaveLength(1);

    currentTime += 60_001;
    await provider.getWork('OL27482W');
    expect(urls).toHaveLength(2);
  });

  it('does not cache failures', async () => {
    const { impl, urls } = fakeFetch([{ status: 404, body: {} }]);
    const provider = client({ fetchImpl: impl });
    await expectReason(provider.getWork('OL1W'), 'not_found');
    await expectReason(provider.getWork('OL1W'), 'not_found');
    expect(urls).toHaveLength(2);
  });

  it('throttles requests to the minimum interval', async () => {
    let currentTime = 0;
    const slept: number[] = [];
    const { impl } = fakeFetch([
      { status: 200, body: WORK_BODY },
      { status: 200, body: EDITION_BODY },
    ]);
    const provider = client({
      fetchImpl: impl,
      now: () => currentTime,
      sleep: async (ms) => {
        slept.push(ms);
        currentTime += ms;
      },
      minRequestIntervalMs: 1_100,
    });

    await provider.getWork('OL27482W');
    expect(slept).toHaveLength(0); // The first request is never throttled.
    await provider.getEdition('OL33891995M');
    expect(slept).toEqual([1_100]);
  });

  it('spaces parallel requests by the minimum interval (#299)', async () => {
    let currentTime = 0;
    const slept: number[] = [];
    const starts: number[] = [];
    const provider = client({
      fetchImpl: async () => {
        starts.push(currentTime);
        return {
          status: 200,
          json: async () => WORK_BODY,
        } satisfies OpenLibraryFetchResponse;
      },
      now: () => currentTime,
      sleep: async (ms) => {
        slept.push(ms);
        // Yield a macrotask (like real setTimeout) so the preceding fetch starts
        // before the fake clock advances.
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        currentTime += ms;
      },
      minRequestIntervalMs: 1_100,
    });

    await Promise.all([
      provider.getWork('OL1W'),
      provider.getWork('OL2W'),
      provider.getWork('OL3W'),
    ]);

    expect(slept).toEqual([1_100, 1_100]);
    expect(starts).toEqual([0, 1_100, 2_200]);
  });

  it('shares one upstream request between identical parallel lookups', async () => {
    const { impl, urls } = fakeFetch([{ status: 200, body: WORK_BODY }]);
    const slept: number[] = [];
    const provider = client({
      fetchImpl: impl,
      minRequestIntervalMs: 1_100,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });

    const results = await Promise.all(Array.from({ length: 10 }, () => provider.getWork('OL1W')));

    expect(urls).toHaveLength(1);
    expect(slept).toHaveLength(0);
    for (const result of results) expect(result).toEqual(results[0]);
  });

  it('shares a failure with parallel callers but retries it afterwards', async () => {
    const { impl, urls } = fakeFetch([
      { status: 500, body: {} },
      { status: 200, body: WORK_BODY },
    ]);
    const provider = client({ fetchImpl: impl });

    await Promise.all([
      expectReason(provider.getWork('OL1W'), 'upstream'),
      expectReason(provider.getWork('OL1W'), 'upstream'),
    ]);
    expect(urls).toHaveLength(1);

    await expect(provider.getWork('OL1W')).resolves.toBeDefined();
    expect(urls).toHaveLength(2);
  });

  it('rejects a burst beyond the queue limit instead of queueing past the timeout', async () => {
    let time = 0;
    const starts: number[] = [];
    const provider = client({
      fetchImpl: async () => {
        starts.push(time);
        return { status: 200, json: async () => WORK_BODY };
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
      Array.from({ length: 60 }, (_, index) => provider.getWork(`OL${index + 1}W`)),
    );

    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(60 - starts.length);
    expect(rejected.length).toBeGreaterThan(0);
    for (const { reason } of rejected) {
      expect(reason).toBeInstanceOf(BooksMetadataError);
      expect((reason as BooksMetadataError).reason).toBe('rate_limited');
    }
    // Every accepted request starts within the default 10 s fetch timeout.
    expect(Math.max(...starts)).toBeLessThan(10_000);

    // The queue drains, so later lookups are accepted again.
    await expect(provider.getWork('OL999W')).resolves.toBeDefined();
  });
});
