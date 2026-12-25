import { describe, expect, it, vi } from 'vitest';
import { runTvImport } from './engine.js';
import type { TvEpisodeWrite, TvImportItemRow, TvImportStore } from './store.js';

/** A stored row: file links go null when the import clears them. */
type FakeEpisode = Omit<TvEpisodeWrite, 'mediaItemId' | 'filePath'> & {
  mediaItemId: string | null;
  filePath: string | null;
  /** Created by the metadata refresh, not the import (#131). */
  providerCreated?: boolean;
};

interface FakeState {
  items: TvImportItemRow[];
  /** Synced series items — the series-level TMDB id source (issue #278). */
  seriesItems: TvImportItemRow[];
  series: Array<{ id: string; title: string; tmdbId: number | null }>;
  seasons: Array<{ id: string; seriesId: string; seasonNumber: number }>;
  episodes: FakeEpisode[];
}

function fakeStore(state: Partial<FakeState> = {}): TvImportStore & { state: FakeState } {
  const full: FakeState = { items: [], seriesItems: [], series: [], seasons: [], episodes: [], ...state };
  let nextId = 1;
  const store: TvImportStore & { state: FakeState } = {
    state: full,
    listEpisodeItems: vi.fn(async () => full.items),
    listSeriesItems: vi.fn(async () => full.seriesItems),
    listSeriesRows: vi.fn(async () =>
      full.series.map(({ id, title, tmdbId }) => ({ id, title, tmdbId })),
    ),
    findSeriesByTmdbId: vi.fn(async (tmdbId: number) => {
      return full.series.find((series) => series.tmdbId === tmdbId) ?? null;
    }),
    findSeriesByTitle: vi.fn(async (title: string) => {
      return full.series.find((series) => series.title === title) ?? null;
    }),
    createSeries: vi.fn(async (row: { title: string; tmdbId: number | null }) => {
      const created = { id: `series-${nextId++}`, ...row };
      full.series.push(created);
      return { id: created.id };
    }),
    repairSeriesTmdbId: vi.fn(async (seriesId: string, wrongTmdbId: number, tmdbId: number) => {
      const row = full.series.find((series) => series.id === seriesId);
      if (row?.tmdbId !== wrongTmdbId || full.series.some((series) => series.tmdbId === tmdbId)) {
        return false;
      }
      row.tmdbId = tmdbId;
      // Like replaceSeriesTmdbId: the wrong match's episodes go, unless
      // they have a file.
      const seasonIds = full.seasons.filter((s) => s.seriesId === seriesId).map((s) => s.id);
      full.episodes = full.episodes.filter(
        (episode) =>
          !(
            seasonIds.includes(episode.seasonId) &&
            episode.providerCreated === true &&
            episode.mediaItemId === null &&
            episode.filePath === null
          ),
      );
      return true;
    }),
    findSeason: vi.fn(async (seriesId: string, seasonNumber: number) => {
      return full.seasons.find((season) => season.seriesId === seriesId && season.seasonNumber === seasonNumber) ?? null;
    }),
    createSeason: vi.fn(async (seriesId: string, seasonNumber: number) => {
      const created = { id: `season-${nextId++}`, seriesId, seasonNumber };
      full.seasons.push(created);
      return { id: created.id };
    }),
    upsertEpisode: vi.fn(async (row: TvEpisodeWrite) => {
      const existing = full.episodes.find((episode) => fakeEpisodeId(episode) === fakeEpisodeId(row));
      if (existing === undefined) {
        full.episodes.push({ ...row });
      } else {
        Object.assign(existing, row, { title: row.title ?? existing.title });
      }
    }),
    listEpisodeLinks: vi.fn(async () =>
      full.episodes.flatMap((episode) =>
        episode.mediaItemId === null
          ? []
          : [{ ...episode, id: fakeEpisodeId(episode), mediaItemId: episode.mediaItemId }],
      ),
    ),
    clearEpisodeFiles: vi.fn(async (ids: string[]) => {
      for (const episode of full.episodes) {
        if (ids.includes(fakeEpisodeId(episode))) {
          Object.assign(episode, { mediaItemId: null, filePath: null, quality: null });
        }
      }
    }),
  };
  return store;
}

function fakeEpisodeId(row: { seasonId: string; episodeNumber: string }): string {
  return `${row.seasonId}:${row.episodeNumber}`;
}

function item(id: string, details: Record<string, unknown> | null, title = 'Pilot'): TvImportItemRow {
  return { id, title, details };
}

describe('runTvImport — attribution', () => {
  it('imports a fully-reported jellyfin-style episode', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/tv/Breaking Bad S01E01 Pilot.mkv',
          seasonNumber: 1,
          episodeNumber: 1,
          seriesTitle: 'Breaking Bad',
          // The episode's OWN TMDB id — not the series id (issue #278).
          providerIds: { Tmdb: '62085', Tvdb: '81189' },
        }),
      ],
      // The series-level id lives on the synced series item.
      seriesItems: [item('mi-series-1', { providerIds: { Tmdb: 1396 } }, 'Breaking Bad')],
    });
    const summary = await runTvImport(store);

    // The created series carries the series item's id, never the episode's.
    expect(store.state.series).toEqual([
      { id: 'series-1', title: 'Breaking Bad', tmdbId: 1396 },
    ]);
    expect(store.state.seasons).toEqual([{ id: 'season-2', seriesId: 'series-1', seasonNumber: 1 }]);
    expect(store.state.episodes).toEqual([
      {
        seasonId: 'season-2',
        episodeNumber: '1',
        title: 'Pilot',
        mediaItemId: 'mi-1',
        filePath: '/data/tv/Breaking Bad S01E01 Pilot.mkv',
        quality: null,
      },
    ]);
    expect(summary).toEqual({
      itemsScanned: 1,
      seriesCreated: 1,
      seriesMatched: 0,
      seriesIdRepaired: 0,
      episodesWritten: 1,
      episodesUnlinked: 0,
      episodesGraded: 0,
      seriesAttributedFromFilename: 0,
      unparsed: [],
      parseSuccessRate: 1,
    });
  });

  it('falls back to filename parsing when the server reports no numbering', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/tv/Show/Show.S02E05.mkv', seriesTitle: 'Show' })],
    });
    await runTvImport(store);

    expect(store.state.seasons[0]?.seasonNumber).toBe(2);
    expect(store.state.episodes[0]?.episodeNumber).toBe('5');
  });

  it('writes one row per episode for multi-episode files', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/data/tv/Show.S01E02E03.mkv', seriesTitle: 'Show' })],
    });
    const summary = await runTvImport(store);

    expect(store.state.episodes.map((row) => row.episodeNumber)).toEqual(['2', '3']);
    expect(summary.episodesWritten).toBe(2);
    expect(summary.itemsScanned).toBe(1);
    expect(summary.parseSuccessRate).toBe(1);
  });

  it('expands multi-episode walker ranges via episodeNumberEnd', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/tv/Breaking Bad S01E01-E02.mkv',
          seasonNumber: 1,
          episodeNumber: 1,
          episodeNumberEnd: 2,
          seriesTitle: 'Breaking Bad',
        }),
      ],
    });
    const summary = await runTvImport(store);

    expect(store.state.episodes.map((row) => row.episodeNumber)).toEqual(['1', '2']);
    expect(summary.episodesWritten).toBe(2);
  });

  it('prefers walker numbering over the filename', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/tv/Show.S99E99.mkv',
          seasonNumber: 3,
          episodeNumber: 7,
          seriesTitle: 'Show',
        }),
      ],
    });
    await runTvImport(store);
    expect(store.state.episodes[0]).toMatchObject({ episodeNumber: '7' });
    expect(store.state.seasons[0]).toMatchObject({ seasonNumber: 3 });
  });
});

describe('runTvImport — multi-episode files (issue #285)', () => {
  const RANGE_PATH = '/data/tv/Show S01E01-E02.480p.DVDRip.mkv';
  const SINGLE_PATH = '/data/tv/Show S01E02.1080p.WEB-DL.mkv';

  function episodeItem(
    id: string,
    filePath: string,
    first: number,
    last: number | null,
    title: string,
  ): TvImportItemRow {
    return item(
      id,
      {
        filePath,
        seasonNumber: 1,
        episodeNumber: first,
        ...(last === null ? {} : { episodeNumberEnd: last }),
        seriesTitle: 'Show',
      },
      title,
    );
  }

  /** Episode number → linked item, for the rows that have a file. */
  function links(store: { state: FakeState }): Record<string, string> {
    return Object.fromEntries(
      store.state.episodes.flatMap((row) =>
        row.mediaItemId === null ? [] : [[row.episodeNumber, row.mediaItemId]],
      ),
    );
  }

  it('titles only the first episode and keeps the stored title of the others', async () => {
    const store = fakeStore({
      items: [episodeItem('mi-range', '/data/tv/Show S01E01-E03.mkv', 1, 3, 'Pilot')],
      series: [{ id: 'series-1', title: 'Show', tmdbId: null }],
      seasons: [{ id: 'season-1', seriesId: 'series-1', seasonNumber: 1 }],
      episodes: [
        {
          seasonId: 'season-1',
          episodeNumber: '2',
          title: 'From TMDB',
          mediaItemId: null,
          filePath: null,
          quality: null,
        },
      ],
    });
    await runTvImport(store);

    const titles = new Map(store.state.episodes.map((row) => [row.episodeNumber, row.title]));
    expect(titles).toEqual(
      new Map([
        ['1', 'Pilot'],
        ['2', 'From TMDB'],
        ['3', null],
      ]),
    );
    expect(links(store)).toEqual({ '1': 'mi-range', '2': 'mi-range', '3': 'mi-range' });
  });

  it('clears the episodes a corrected range no longer covers', async () => {
    const store = fakeStore({
      items: [
        episodeItem('mi-range', '/data/tv/Show S01E01-E03.720p.HDTV.mkv', 1, 3, 'Pilot'),
        episodeItem('mi-other', '/data/tv/Show S01E05.mkv', 5, null, 'Fifth'),
      ],
    });
    await runTvImport(store);
    expect(Object.keys(links(store))).toEqual(['1', '2', '3', '5']);

    // The user corrects the item in Jellyfin; its id stays the same.
    store.state.items = [
      episodeItem('mi-range', '/data/tv/Show S01E01-E03.720p.HDTV.mkv', 1, null, 'Pilot'),
      episodeItem('mi-other', '/data/tv/Show S01E05.mkv', 5, null, 'Fifth'),
    ];
    const summary = await runTvImport(store);

    expect(summary.episodesUnlinked).toBe(2);
    expect(links(store)).toEqual({ '1': 'mi-range', '5': 'mi-other' });
    // Both file slots and the grade go: any of them left would keep the
    // episode out of the wanted search or show a stale quality.
    expect(store.state.episodes.find((row) => row.episodeNumber === '2')).toMatchObject({
      mediaItemId: null,
      filePath: null,
      quality: null,
    });
  });

  it('clears stale links before a wrong series id is repaired', async () => {
    // Episode 2 came from the wrong show and is still linked to a file that
    // only holds episode 1. The repair purges the wrong show's episodes only
    // when they have no file, so the link has to be gone by then (#278).
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/tv/Show S01E01.mkv',
          seasonNumber: 1,
          episodeNumber: 1,
          seriesTitle: 'Show',
          providerIds: { Tmdb: '62085' },
        }),
      ],
      seriesItems: [item('mi-series-1', { providerIds: { Tmdb: 1396 } }, 'Show')],
      series: [{ id: 'series-1', title: 'Show', tmdbId: 62085 }],
      seasons: [{ id: 'season-1', seriesId: 'series-1', seasonNumber: 1 }],
      episodes: [
        {
          seasonId: 'season-1',
          episodeNumber: '2',
          title: 'Episode of the wrong show',
          mediaItemId: 'mi-1',
          filePath: '/data/tv/Show S01E01.mkv',
          quality: null,
          providerCreated: true,
        },
      ],
    });
    const summary = await runTvImport(store);

    expect(summary).toMatchObject({ episodesUnlinked: 1, seriesIdRepaired: 1 });
    expect(store.state.episodes.map((row) => row.episodeNumber)).toEqual(['1']);
  });

  it('keeps the links of an item it could not attribute this run', async () => {
    const store = fakeStore({
      items: [episodeItem('mi-range', RANGE_PATH, 1, 2, 'Pilot')],
    });
    await runTvImport(store);
    store.state.items = [item('mi-range', { seriesTitle: 'Show' })];
    const summary = await runTvImport(store);

    expect(summary.unparsed).toEqual([{ itemId: 'mi-range', reason: 'no_file' }]);
    expect(links(store)).toEqual({ '1': 'mi-range', '2': 'mi-range' });
  });

  it.each(['range first', 'range last'])(
    'leaves an episode with its own file to that file (%s)',
    async (order) => {
      const items = [
        episodeItem('mi-range', RANGE_PATH, 1, 2, 'Pilot'),
        episodeItem('mi-single', SINGLE_PATH, 2, null, 'Second'),
      ];
      const store = fakeStore({ items: order === 'range first' ? items : items.reverse() });
      const summary = await runTvImport(store);

      expect(links(store)).toEqual({ '1': 'mi-range', '2': 'mi-single' });
      expect(store.state.episodes.find((row) => row.episodeNumber === '2')).toMatchObject({
        title: 'Second',
        filePath: SINGLE_PATH,
        quality: { resolution: '1080p', source: 'web' },
      });
      expect(summary.episodesWritten).toBe(2);
    },
  );

  it('takes the episode back when the separate file is gone', async () => {
    const range = episodeItem('mi-range', RANGE_PATH, 1, 2, 'Pilot');
    const store = fakeStore({
      items: [range, episodeItem('mi-single', SINGLE_PATH, 2, null, 'Second')],
    });
    await runTvImport(store);
    store.state.items = [range];
    await runTvImport(store);

    expect(links(store)).toEqual({ '1': 'mi-range', '2': 'mi-range' });
  });

  it.each<[string, number, number, string[]]>([
    // Jellyfin reports both of these as 1–3; only the name tells them apart.
    ['/data/tv/Show S01E01E03.mkv', 1, 3, ['1', '3']],
    ['/data/tv/Show S01E01-E03.mkv', 1, 3, ['1', '2', '3']],
    ['/data/tv/Show S01E01-03.mkv', 1, 3, ['1', '2', '3']],
    // The name disagrees with the server's numbering: the server wins.
    ['/data/tv/Show S01E01E03.mkv', 1, 4, ['1', '2', '3', '4']],
    ['/data/tv/Show S02E01E03.mkv', 1, 3, ['1', '2', '3']],
    ['/data/tv/double feature.mkv', 1, 2, ['1', '2']],
  ])('expands %s reported as %i–%i', async (filePath, first, last, expected) => {
    const store = fakeStore({ items: [episodeItem('mi-1', filePath, first, last, 'Pilot')] });
    await runTvImport(store);

    expect(store.state.episodes.map((row) => row.episodeNumber)).toEqual(expected);
  });
});

describe('runTvImport — series matching', () => {
  it('matches an existing series by tmdb id without creating', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/x.mkv',
          seasonNumber: 1,
          episodeNumber: 1,
          seriesTitle: 'Different Local Name',
          // The episode's own id — the match comes from the series item.
          providerIds: { Tmdb: 62085 },
        }),
      ],
      seriesItems: [
        item('mi-series-1', { providerIds: { Tmdb: 1396 } }, 'Different Local Name'),
      ],
      series: [{ id: 'series-existing', title: 'Breaking Bad', tmdbId: 1396 }],
    });
    const summary = await runTvImport(store);

    expect(store.state.series).toHaveLength(1);
    expect(summary.seriesMatched).toBe(1);
    expect(summary.seriesCreated).toBe(0);
    expect(store.state.episodes[0]?.seasonId).toBeTruthy();
  });

  it('matches by exact title when no provider id is reported', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/x.mkv',
          seasonNumber: 1,
          episodeNumber: 1,
          seriesTitle: 'Show',
        }),
      ],
      series: [{ id: 'series-existing', title: 'Show', tmdbId: null }],
    });
    const summary = await runTvImport(store);
    expect(summary.seriesMatched).toBe(1);
    expect(store.state.series).toHaveLength(1);
  });

  it('reuses an existing season and caches per series+season', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', { filePath: '/a.mkv', seasonNumber: 1, episodeNumber: 1, seriesTitle: 'Show' }),
        item('mi-2', { filePath: '/b.mkv', seasonNumber: 1, episodeNumber: 2, seriesTitle: 'Show' }),
      ],
    });
    await runTvImport(store);

    expect(store.state.seasons).toHaveLength(1);
    expect(store.findSeason).toHaveBeenCalledTimes(1);
    expect(store.createSeason).toHaveBeenCalledTimes(1);
    expect(store.state.episodes).toHaveLength(2);
  });
});

describe('runTvImport — series TMDB id from series items (issue #278)', () => {
  it('never writes an episode-level TMDB id onto a created series', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/tv/Breaking Bad S01E01 Pilot.mkv',
          seasonNumber: 1,
          episodeNumber: 1,
          seriesTitle: 'Breaking Bad',
          providerIds: { Tmdb: '62085' },
        }),
      ],
    });
    const summary = await runTvImport(store);

    // No synced series item: the series is created WITHOUT an id — the
    // episode's 62085 is an episode id and never lands on the row.
    expect(store.state.series).toEqual([
      { id: 'series-1', title: 'Breaking Bad', tmdbId: null },
    ]);
    expect(summary.seriesCreated).toBe(1);
    expect(summary.seriesIdRepaired).toBe(0);
  });

  it('repairs a row whose TMDB id came from an episode, then settles', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/tv/Show S01E01.mkv',
          seasonNumber: 1,
          episodeNumber: 1,
          seriesTitle: 'Show',
          providerIds: { Tmdb: '62085' },
        }),
      ],
      series: [{ id: 'series-bad', title: 'Show', tmdbId: 62085 }],
      seriesItems: [item('mi-series-1', { providerIds: { Tmdb: 1396 } }, 'Show')],
    });
    const summary = await runTvImport(store);

    expect(store.state.series[0]?.tmdbId).toBe(1396);
    expect(summary.seriesIdRepaired).toBe(1);
    expect(summary.seriesMatched).toBe(1);

    // The repair settles: the next run matches by the corrected id.
    const second = await runTvImport(store);
    expect(second.seriesIdRepaired).toBe(0);
    expect(store.state.series).toHaveLength(1);
  });

  it('never overwrites an id that no episode item carries (a manual match)', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/tv/Show S01E01.mkv',
          seasonNumber: 1,
          episodeNumber: 1,
          seriesTitle: 'Show',
          providerIds: { Tmdb: '62085' },
        }),
      ],
      // The user replaced the media server's match by hand (#131).
      series: [{ id: 'series-manual', title: 'Show', tmdbId: 777 }],
      seriesItems: [item('mi-series-1', { providerIds: { Tmdb: 1396 } }, 'Show')],
    });
    const summary = await runTvImport(store);

    expect(store.state.series).toEqual([{ id: 'series-manual', title: 'Show', tmdbId: 777 }]);
    expect(summary.seriesIdRepaired).toBe(0);
  });

  it('skips the repair when another row already holds the target id', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/tv/Remake S01E01.mkv',
          seasonNumber: 1,
          episodeNumber: 1,
          seriesTitle: 'Remake',
          providerIds: { Tmdb: '111' },
        }),
      ],
      series: [
        { id: 'series-a', title: 'Remake', tmdbId: 111 },
        { id: 'series-b', title: 'Remake', tmdbId: 222 },
      ],
      seriesItems: [item('mi-series-1', { providerIds: { Tmdb: 222 } }, 'Remake')],
    });
    const summary = await runTvImport(store);

    // The unique index on tmdb_id makes the collision a skip, not a write.
    expect(store.state.series.map((row) => row.tmdbId)).toEqual([111, 222]);
    expect(summary.seriesIdRepaired).toBe(0);
  });

  it('leaves id-less and unanchored rows alone', async () => {
    const store = fakeStore({
      items: [],
      series: [
        { id: 'series-null', title: 'No Id', tmdbId: null },
        { id: 'series-unanchored', title: 'Not On The Server', tmdbId: 999 },
      ],
      seriesItems: [],
    });
    const summary = await runTvImport(store);
    expect(store.state.series.map((row) => row.tmdbId)).toEqual([null, 999]);
    expect(summary.seriesIdRepaired).toBe(0);
  });

  it('resolves a remake title collision to the first series item', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/data/tv/Show S01E01.mkv',
          seasonNumber: 1,
          episodeNumber: 1,
          seriesTitle: 'Show',
        }),
      ],
      seriesItems: [
        item('mi-series-1', { providerIds: { Tmdb: 111 } }, 'Show'),
        item('mi-series-2', { providerIds: { Tmdb: 222 } }, 'Show'),
      ],
    });
    await runTvImport(store);
    expect(store.state.series[0]?.tmdbId).toBe(111);
  });
});

describe('runTvImport — unparsed reporting', () => {
  it('reports items that cannot be attributed, with static reasons only', async () => {
    const store = fakeStore({
      items: [
        item('mi-nofile', { seasonNumber: 1, episodeNumber: 1, seriesTitle: 'Show' }),
        item('mi-noseries', { filePath: '/data/tv/Show.S01E01.mkv' }, 'No series name'),
        item('mi-garbage', { filePath: '/data/tv/random.mkv', seriesTitle: 'Show' }),
        item('mi-noseason', { filePath: '/data/tv/Show - Episode 5.mkv', seriesTitle: 'Show' }),
        item('mi-ok', { filePath: '/data/tv/Show.S01E01.mkv', seriesTitle: 'Show' }),
      ],
    });
    const summary = await runTvImport(store);

    expect(summary.unparsed).toEqual([
      { itemId: 'mi-nofile', reason: 'no_file' },
      { itemId: 'mi-noseries', reason: 'no_series' },
      { itemId: 'mi-garbage', reason: 'no_numbering' },
      { itemId: 'mi-noseason', reason: 'no_season' },
    ]);
    expect(summary.itemsScanned).toBe(5);
    expect(summary.episodesWritten).toBe(1);
    expect(summary.parseSuccessRate).toBe(0.2);
  });

  it('never puts a path or filename into the summary', async () => {
    const store = fakeStore({
      items: [item('mi-1', { filePath: '/secret/library/Show.mkv', seriesTitle: 'Show' })],
    });
    const summary = await runTvImport(store);
    expect(JSON.stringify(summary)).not.toContain('/secret');
  });

  it('returns a null success rate for an empty library', async () => {
    const summary = await runTvImport(fakeStore());
    expect(summary).toEqual({
      itemsScanned: 0,
      seriesCreated: 0,
      seriesMatched: 0,
      seriesIdRepaired: 0,
      episodesWritten: 0,
      episodesUnlinked: 0,
      episodesGraded: 0,
      seriesAttributedFromFilename: 0,
      unparsed: [],
      parseSuccessRate: null,
    });
  });
});

describe('runTvImport — quality grading (issue #110)', () => {
  it('writes the parsed quality on every row of a scene-named file', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/tv/Show/Season 01/Show.S01E02E03.1080p.WEB-DL.mkv',
          seriesTitle: 'Show',
        }),
      ],
    });
    const summary = await runTvImport(store);

    expect(store.state.episodes).toHaveLength(2);
    for (const row of store.state.episodes) {
      expect(row.quality).toEqual({
        resolution: '1080p',
        source: 'web',
        gradedFrom: 'filename',
      });
    }
    expect(summary.episodesWritten).toBe(2);
    expect(summary.episodesGraded).toBe(2);
  });

  it('writes null quality — never a guess — when tokens are one-sided or absent', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/tv/Show/Show.S01E01.1080p.mkv',
          seasonNumber: 1,
          episodeNumber: 1,
          seriesTitle: 'Show',
        }),
        item('mi-2', {
          filePath: '/tv/Show/Show.S01E02.mkv',
          seasonNumber: 1,
          episodeNumber: 2,
          seriesTitle: 'Show',
        }),
      ],
    });
    const summary = await runTvImport(store);

    expect(store.state.episodes.map((row) => row.quality)).toEqual([null, null]);
    expect(summary.episodesWritten).toBe(2);
    expect(summary.episodesGraded).toBe(0);
  });

  it('grades a single episode row independently of its siblings', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/tv/Show/Show.S01E01.720p.HDTV.x264.mkv',
          seasonNumber: 1,
          episodeNumber: 1,
          seriesTitle: 'Show',
        }),
        item('mi-2', {
          filePath: '/tv/Show/Show.S01E02.mkv',
          seasonNumber: 1,
          episodeNumber: 2,
          seriesTitle: 'Show',
        }),
      ],
    });
    const summary = await runTvImport(store);

    expect(summary.episodesGraded).toBe(1);
    expect(store.state.episodes[0]?.quality).toEqual({
      resolution: '720p',
      source: 'hdtv',
      gradedFrom: 'filename',
    });
    expect(store.state.episodes[1]?.quality).toBeNull();
  });
});

describe('runTvImport — filename series attribution (issue #98, opt-in)', () => {
  const loose = (filePath: string): TvImportItemRow => item('mi-1', { filePath });

  it('stays off by default: a parseable filename is still no_series', async () => {
    const store = fakeStore({
      items: [loose('/tv/Abbott Elementary - S01E01 - Pilot WEBDL-1080p.mkv')],
    });
    const summary = await runTvImport(store);

    expect(summary.unparsed).toEqual([{ itemId: 'mi-1', reason: 'no_series' }]);
    expect(store.state.series).toHaveLength(0);
    expect(summary.seriesAttributedFromFilename).toBe(0);
  });

  it('derives the series title from the filename when enabled', async () => {
    const store = fakeStore({
      items: [loose('/tv/Abbott Elementary - S01E01 - Pilot WEBDL-1080p.mkv')],
    });
    const summary = await runTvImport(store, { filenameSeriesAttribution: true });

    expect(store.state.series).toEqual([
      { id: 'series-1', title: 'Abbott Elementary', tmdbId: null },
    ]);
    expect(store.state.episodes).toHaveLength(1);
    expect(summary.seriesAttributedFromFilename).toBe(1);
    expect(summary.unparsed).toEqual([]);
    expect(summary.parseSuccessRate).toBe(1);
  });

  it('scene-style names yield clean titles and still grade quality', async () => {
    const store = fakeStore({
      items: [loose('/tv/Abbott.Elementary.1080p.WEBDL.S01E01.mkv')],
    });
    const summary = await runTvImport(store, { filenameSeriesAttribution: true });

    expect(store.state.series[0]?.title).toBe('Abbott Elementary');
    expect(store.state.episodes[0]?.quality).toEqual({
      resolution: '1080p',
      source: 'web',
      gradedFrom: 'filename',
    });
    expect(summary.seriesAttributedFromFilename).toBe(1);
  });

  it('matches an existing series by the derived title', async () => {
    const store = fakeStore({
      items: [loose('/tv/Abbott.Elementary.S01E01.mkv')],
      series: [{ id: 'series-existing', title: 'Abbott Elementary', tmdbId: null }],
    });
    const summary = await runTvImport(store, { filenameSeriesAttribution: true });

    expect(store.state.series).toHaveLength(1);
    expect(summary.seriesMatched).toBe(1);
    expect(summary.seriesCreated).toBe(0);
    expect(summary.seriesAttributedFromFilename).toBe(1);
  });

  it('media-server data still wins: a reported seriesTitle bypasses the fallback', async () => {
    const store = fakeStore({
      items: [
        item('mi-1', {
          filePath: '/tv/Other.Show.S01E01.mkv',
          seasonNumber: 1,
          episodeNumber: 1,
          seriesTitle: 'Breaking Bad',
        }),
      ],
    });
    const summary = await runTvImport(store, { filenameSeriesAttribution: true });

    expect(store.state.series[0]?.title).toBe('Breaking Bad');
    expect(summary.seriesAttributedFromFilename).toBe(0);
  });

  it('still reports no_series when the filename yields no title', async () => {
    const store = fakeStore({ items: [loose('/tv/S01E01.mkv')] });
    const summary = await runTvImport(store, { filenameSeriesAttribution: true });

    expect(summary.unparsed).toEqual([{ itemId: 'mi-1', reason: 'no_series' }]);
    expect(store.state.series).toHaveLength(0);
    expect(summary.seriesAttributedFromFilename).toBe(0);
  });

  it('attributes 1x02 shorthand files too', async () => {
    const store = fakeStore({ items: [loose('/tv/Show 1x02.mkv')] });
    const summary = await runTvImport(store, { filenameSeriesAttribution: true });

    expect(store.state.series[0]?.title).toBe('Show');
    expect(store.state.seasons[0]?.seasonNumber).toBe(1);
    expect(store.state.episodes[0]?.episodeNumber).toBe('2');
    expect(summary.seriesAttributedFromFilename).toBe(1);
  });
});