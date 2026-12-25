import { describe, expect, it, vi } from 'vitest';
import type {
  TvMetadataEpisode,
  TvMetadataSearchHit,
  TvMetadataSeries,
} from '@mediarr/shared';
import type { TvMetadataProvider } from './types.js';
import { TvMetadataError } from './types.js';
import { pickUnambiguousMatch, runTvMetadataRefresh, toAirDate } from './refresh.js';
import type {
  TvEpisodeMetadataWrite,
  TvRefreshStore,
  TvSeriesMetadataValues,
} from './refresh-store.js';

interface FakeState {
  series: Array<{ id: string; title: string; tmdbId: number | null; monitored: boolean }>;
  seasons: Array<{ id: string; seriesId: string; seasonNumber: number }>;
  episodes: Array<{
    id: string;
    seasonId: string;
    episodeNumber: string;
    title: string | null;
    airDate: Date | null;
    stillUrl: string | null;
    mediaItemId: string | null;
    filePath: string | null;
    // Set by the engine's creates (#131); hand-pushed fixture rows omit it.
    providerCreated?: boolean;
    monitored?: boolean;
  }>;
  updates: Array<{ id: string; values: { title?: string; airDate?: Date; stillUrl?: string } }>;
  seriesUpdates: Array<{ id: string; values: TvSeriesMetadataValues }>;
}

function fakeStore(state: Partial<FakeState> = {}): TvRefreshStore & { state: FakeState } {
  const full: FakeState = {
    series: [],
    seasons: [],
    episodes: [],
    updates: [],
    seriesUpdates: [],
    ...state,
  };
  let nextId = 1;
  const store: TvRefreshStore & { state: FakeState } = {
    state: full,
    listMonitoredIdentifiedSeries: vi.fn(async () =>
      full.series
        .filter((row) => row.monitored && row.tmdbId !== null)
        .map((row) => ({ id: row.id, tmdbId: row.tmdbId as number })),
    ),
    listUnmatchedMonitoredSeries: vi.fn(async () =>
      full.series
        .filter((row) => row.monitored && row.tmdbId === null)
        .map((row) => ({ id: row.id, title: row.title })),
    ),
    // Mirrors the real store's contract: conflict-checked adoption that
    // mutates the fake state, so a matched series is identified for the
    // sweep that follows in the same run.
    adoptSeriesTmdbId: vi.fn(async (id: string, tmdbId: number) => {
      const target = full.series.find((row) => row.id === id);
      if (target === undefined || target.tmdbId !== null) {
        return false;
      }
      const conflict = full.series.some((row) => row.id !== id && row.tmdbId === tmdbId);
      if (conflict) {
        return false;
      }
      target.tmdbId = tmdbId;
      return true;
    }),
    findSeason: vi.fn(async (seriesId: string, seasonNumber: number) => {
      return full.seasons.find((s) => s.seriesId === seriesId && s.seasonNumber === seasonNumber) ?? null;
    }),
    createSeason: vi.fn(async (seriesId: string, seasonNumber: number) => {
      const created = { id: `season-${nextId++}`, seriesId, seasonNumber };
      full.seasons.push(created);
      return { id: created.id };
    }),
    listEpisodes: vi.fn(async (seasonId: string) =>
      full.episodes
        .filter((row) => row.seasonId === seasonId)
        .map((row) => ({ id: row.id, episodeNumber: row.episodeNumber })),
    ),
    updateEpisodeMetadata: vi.fn(
      async (id: string, values: { title?: string; airDate?: Date; stillUrl?: string }) => {
        full.updates.push({ id, values });
      },
    ),
    insertEpisode: vi.fn(async (row: TvEpisodeMetadataWrite) => {
      full.episodes.push({
        id: `ep-${nextId++}`,
        seasonId: row.seasonId,
        episodeNumber: row.episodeNumber,
        title: row.title,
        airDate: row.airDate,
        stillUrl: row.stillUrl,
        mediaItemId: null,
        filePath: null,
        providerCreated: row.providerCreated,
        ...(row.monitored !== undefined ? { monitored: row.monitored } : {}),
      });
    }),
    purgeStaleProviderEpisodes: vi.fn(
      async (
        seriesId: string,
        tmdbId: number,
        keepBySeason: ReadonlyMap<number, ReadonlySet<string>>,
      ) => {
        if (!full.series.some((row) => row.id === seriesId && row.tmdbId === tmdbId)) {
          return 0;
        }
        const seasonNumbers = new Map(
          full.seasons
            .filter((s) => s.seriesId === seriesId)
            .map((s) => [s.id, s.seasonNumber]),
        );
        const stale = new Set(
          full.episodes
            .filter((ep) => {
              const seasonNumber = seasonNumbers.get(ep.seasonId);
              return (
                seasonNumber !== undefined &&
                ep.providerCreated === true &&
                ep.mediaItemId === null &&
                ep.filePath === null &&
                keepBySeason.get(seasonNumber)?.has(ep.episodeNumber) !== true
              );
            })
            .map((ep) => ep.id),
        );
        full.episodes = full.episodes.filter((ep) => !stale.has(ep.id));
        return stale.size;
      },
    ),
    updateSeriesMetadata: vi.fn(async (id: string, values: TvSeriesMetadataValues) => {
      full.seriesUpdates.push({ id, values });
    }),
  };
  return store;
}

function fakeProvider(overrides: Partial<TvMetadataProvider> = {}): TvMetadataProvider {
  return {
    searchSeries: vi.fn().mockResolvedValue([]),
    getSeries: vi.fn().mockResolvedValue(null),
    getSeasonEpisodes: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function metadataSeries(overrides: Partial<TvMetadataSeries> = {}): TvMetadataSeries {
  return {
    tmdbId: 1396,
    title: 'Breaking Bad',
    overview: null,
    posterUrl: null,
    firstAiredAt: '2008-01-20',
    status: 'Returning Series',
    network: null,
    seasons: [{ seasonNumber: 1, episodeCount: 2 }],
    ...overrides,
  };
}

function metadataEpisode(overrides: Partial<TvMetadataEpisode> = {}): TvMetadataEpisode {
  return {
    seasonNumber: 1,
    episodeNumber: 1,
    title: 'Pilot',
    overview: null,
    airDate: '2008-01-20',
    stillUrl: null,
    ...overrides,
  };
}

function trackedSeries(
  state: FakeState,
  id = 'series-1',
  tmdbId: number | null = 1396,
  title = 'Breaking Bad',
): string {
  state.series.push({ id, title, tmdbId, monitored: true });
  return id;
}

function searchHit(tmdbId: number, title: string): TvMetadataSearchHit {
  return { tmdbId, title, overview: null, posterUrl: null, firstAiredAt: null };
}

describe('toAirDate', () => {
  it('parses valid YYYY-MM-DD to a UTC-midnight Date', () => {
    expect(toAirDate('2026-12-01')?.toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  it('returns null for null, malformed and calendar-invalid dates', () => {
    expect(toAirDate(null)).toBeNull();
    expect(toAirDate('')).toBeNull();
    expect(toAirDate('not-a-date')).toBeNull();
    expect(toAirDate('2026-12-1')).toBeNull();
    // Date would silently roll this over to March.
    expect(toAirDate('2026-02-30')).toBeNull();
  });
});

describe('runTvMetadataRefresh', () => {
  it('creates episodes the provider knows about but no file matches yet', async () => {
    const store = fakeStore();
    const seriesId = trackedSeries(store.state);
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(metadataSeries()),
      getSeasonEpisodes: vi.fn().mockResolvedValue([
        metadataEpisode({ episodeNumber: 1, title: 'Pilot', airDate: '2008-01-20' }),
        metadataEpisode({ episodeNumber: 2, title: "Cat's in the Bag...", airDate: '2008-01-27' }),
      ]),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary).toEqual({
      seriesRefreshed: 1,
      seriesFailed: 0,
      // The provider's status + first-air date backfill the series row (#123).
      seriesMetadataUpdated: 1,
      seriesMatched: 0,
      seriesUnresolved: 0,
      seasonsCreated: 1,
      episodesCreated: 2,
      episodesUpdated: 0,
      episodesSkipped: 0,
      episodesPurged: 0,
    });
    expect(store.state.episodes).toEqual([
      {
        id: 'ep-2',
        seasonId: 'season-1',
        episodeNumber: '1',
        title: 'Pilot',
        airDate: new Date('2008-01-20T00:00:00.000Z'),
        stillUrl: null,
        mediaItemId: null,
        filePath: null,
        providerCreated: true,
      },
      {
        id: 'ep-3',
        seasonId: 'season-1',
        episodeNumber: '2',
        title: "Cat's in the Bag...",
        airDate: new Date('2008-01-27T00:00:00.000Z'),
        stillUrl: null,
        mediaItemId: null,
        filePath: null,
        providerCreated: true,
      },
    ]);
    expect(seriesId).toBe('series-1');
  });

  it('refreshes existing rows write-through and never erases with nulls', async () => {
    const store = fakeStore();
    const seriesId = trackedSeries(store.state);
    store.state.seasons.push({ id: 'season-9', seriesId, seasonNumber: 1 });
    store.state.episodes.push({
      id: 'ep-keep',
      seasonId: 'season-9',
      episodeNumber: '1',
      title: 'Old Title',
      airDate: new Date('2008-01-20T00:00:00.000Z'),
      stillUrl: null,
      mediaItemId: 'mi-1',
      filePath: '/tv/bb/s01e01.mkv',
    });
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(metadataSeries()),
      // Provider knows less than we do: null title/airDate/stillUrl must not
      // touch the tracked row.
      getSeasonEpisodes: vi.fn().mockResolvedValue([
        metadataEpisode({ episodeNumber: 1, title: null, airDate: null, stillUrl: null }),
      ]),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.episodesUpdated).toBe(0);
    expect(summary.episodesCreated).toBe(0);
    expect(store.state.updates).toEqual([]);
    expect(store.state.episodes).toHaveLength(1);
  });

  it('inserts season 0 specials unmonitored (#297)', async () => {
    const store = fakeStore();
    trackedSeries(store.state);
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(
        metadataSeries({
          seasons: [
            { seasonNumber: 0, episodeCount: 1 },
            { seasonNumber: 1, episodeCount: 1 },
          ],
        }),
      ),
      getSeasonEpisodes: vi.fn().mockImplementation(async (_tmdbId: number, seasonNumber: number) =>
        seasonNumber === 0
          ? [metadataEpisode({ seasonNumber: 0, episodeNumber: 1, title: 'Special' })]
          : [metadataEpisode({ seasonNumber: 1, episodeNumber: 1, title: 'Pilot' })],
      ),
    });

    await runTvMetadataRefresh(store, provider);

    const special = store.state.episodes.find((ep) => ep.title === 'Special');
    const regular = store.state.episodes.find((ep) => ep.title === 'Pilot');
    expect(special?.monitored).toBe(false);
    expect(regular?.monitored).toBeUndefined();
  });

  it('purges file-less provider-created episodes absent from the current match (#359)', async () => {
    const store = fakeStore();
    const seriesId = trackedSeries(store.state, 'series-1', 200);
    store.state.seasons.push(
      { id: 'season-1', seriesId, seasonNumber: 1 },
      { id: 'season-2', seriesId, seasonNumber: 2 },
    );
    store.state.episodes.push(
      // Kept: still present in the new match.
      {
        id: 'ep-keep-match',
        seasonId: 'season-1',
        episodeNumber: '1',
        title: 'Old Match Ep 1',
        airDate: null,
        stillUrl: null,
        mediaItemId: null,
        filePath: null,
        providerCreated: true,
      },
      // Purged: absent from season 1 of the new match, no file.
      {
        id: 'ep-stale-s1',
        seasonId: 'season-1',
        episodeNumber: '9',
        title: 'Old Match Extra',
        airDate: null,
        stillUrl: null,
        mediaItemId: null,
        filePath: null,
        providerCreated: true,
      },
      // Purged: season 2 does not exist in the new match, no file.
      {
        id: 'ep-stale-s2',
        seasonId: 'season-2',
        episodeNumber: '1',
        title: 'Old Match S2E1',
        airDate: null,
        stillUrl: null,
        mediaItemId: null,
        filePath: null,
        providerCreated: true,
      },
      // Kept: provider-created row that gained a file.
      {
        id: 'ep-keep-file',
        seasonId: 'season-2',
        episodeNumber: '2',
        title: 'Linked Ep',
        airDate: null,
        stillUrl: null,
        mediaItemId: 'mi-2',
        filePath: '/tv/show/s02e02.mkv',
        providerCreated: true,
      },
      // Kept: user/import-tracked row (not providerCreated).
      {
        id: 'ep-keep-local',
        seasonId: 'season-2',
        episodeNumber: '3',
        title: 'Local Ep',
        airDate: null,
        stillUrl: null,
        mediaItemId: null,
        filePath: null,
        providerCreated: false,
      },
    );
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(
        metadataSeries({ tmdbId: 200, seasons: [{ seasonNumber: 1, episodeCount: 1 }] }),
      ),
      getSeasonEpisodes: vi.fn().mockResolvedValue([
        metadataEpisode({ seasonNumber: 1, episodeNumber: 1, title: 'New Match Ep 1' }),
      ]),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.episodesPurged).toBe(2);
    expect(store.state.episodes.map((ep) => ep.id).sort()).toEqual([
      'ep-keep-file',
      'ep-keep-local',
      'ep-keep-match',
    ]);
  });

  it('does not purge when a season fetch fails or returns no seasons (#359)', async () => {
    const store = fakeStore();
    const seriesId = trackedSeries(store.state, 'series-1', 200);
    store.state.seasons.push({ id: 'season-1', seriesId, seasonNumber: 1 });
    store.state.episodes.push({
      id: 'ep-1',
      seasonId: 'season-1',
      episodeNumber: '1',
      title: 'Keep',
      airDate: null,
      stillUrl: null,
      mediaItemId: null,
      filePath: null,
      providerCreated: true,
    });

    const failing = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(metadataSeries({ tmdbId: 200 })),
      getSeasonEpisodes: vi.fn().mockRejectedValue(new TvMetadataError('upstream')),
    });
    await runTvMetadataRefresh(store, failing);
    expect(store.purgeStaleProviderEpisodes).not.toHaveBeenCalled();

    const empty = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(metadataSeries({ tmdbId: 200, seasons: [] })),
    });
    await runTvMetadataRefresh(store, empty);
    expect(store.purgeStaleProviderEpisodes).not.toHaveBeenCalled();
    expect(store.state.episodes).toHaveLength(1);
  });

  it('keeps a season whose episode list comes back empty although it has episodes', async () => {
    const store = fakeStore();
    const seriesId = trackedSeries(store.state, 'series-1', 200);
    for (const seasonNumber of [1, 2, 3]) {
      store.state.seasons.push({ id: `season-${seasonNumber}`, seriesId, seasonNumber });
      store.state.episodes.push({
        id: `ep-s${seasonNumber}`,
        seasonId: `season-${seasonNumber}`,
        episodeNumber: '9',
        title: null,
        airDate: null,
        stillUrl: null,
        mediaItemId: null,
        filePath: null,
        providerCreated: true,
      });
    }
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(
        metadataSeries({
          tmdbId: 200,
          seasons: [
            { seasonNumber: 1, episodeCount: 1 },
            // Announced with episodes, but the season response has none.
            { seasonNumber: 2, episodeCount: 10 },
            // Really empty: the count agrees with the response.
            { seasonNumber: 3, episodeCount: 0 },
          ],
        }),
      ),
      getSeasonEpisodes: vi.fn(async (_tmdbId: number, seasonNumber: number) =>
        seasonNumber === 1 ? [metadataEpisode({ seasonNumber: 1, episodeNumber: 1 })] : [],
      ),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.episodesPurged).toBe(2);
    expect(store.state.episodes.map((ep) => ep.id)).toContain('ep-s2');
    expect(store.state.episodes.map((ep) => ep.id)).not.toContain('ep-s1');
    expect(store.state.episodes.map((ep) => ep.id)).not.toContain('ep-s3');
  });

  it('does not purge a series that was re-matched while the sweep ran', async () => {
    const store = fakeStore();
    const seriesId = trackedSeries(store.state, 'series-1', 100);
    store.state.seasons.push({ id: 'season-1', seriesId, seasonNumber: 1 });
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(
        metadataSeries({ tmdbId: 100, seasons: [{ seasonNumber: 1, episodeCount: 1 }] }),
      ),
      getSeasonEpisodes: vi.fn(async () => {
        // The user corrects the match and a second refresh fills in the
        // right show's episodes while this sweep still works from id 100.
        const row = store.state.series.find((entry) => entry.id === seriesId);
        if (row !== undefined) row.tmdbId = 200;
        store.state.episodes.push({
          id: 'ep-new-match',
          seasonId: 'season-1',
          episodeNumber: '7',
          title: 'New Match Ep 7',
          airDate: null,
          stillUrl: null,
          mediaItemId: null,
          filePath: null,
          providerCreated: true,
        });
        return [metadataEpisode({ seasonNumber: 1, episodeNumber: 1 })];
      }),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(store.purgeStaleProviderEpisodes).toHaveBeenCalledWith(seriesId, 100, expect.any(Map));
    expect(summary.episodesPurged).toBe(0);
    expect(store.state.episodes.map((ep) => ep.id)).toContain('ep-new-match');
  });

  it('applies corrected provider values to existing rows', async () => {
    const store = fakeStore();
    const seriesId = trackedSeries(store.state);
    store.state.seasons.push({ id: 'season-9', seriesId, seasonNumber: 1 });
    store.state.episodes.push({
      id: 'ep-keep',
      seasonId: 'season-9',
      episodeNumber: '2',
      title: null,
      airDate: null,
      stillUrl: null,
      mediaItemId: 'mi-2',
      filePath: '/tv/bb/s01e02.mkv',
    });
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(metadataSeries()),
      getSeasonEpisodes: vi.fn().mockResolvedValue([
        metadataEpisode({
          episodeNumber: 2,
          title: "Cat's in the Bag...",
          airDate: '2008-01-27',
          stillUrl: 'https://still.invalid/2.jpg',
        }),
      ]),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.episodesUpdated).toBe(1);
    expect(store.state.updates).toEqual([
      {
        id: 'ep-keep',
        values: {
          title: "Cat's in the Bag...",
          airDate: new Date('2008-01-27T00:00:00.000Z'),
          stillUrl: 'https://still.invalid/2.jpg',
        },
      },
    ]);
  });

  it('skips provider episodes covered by a multi-episode range row', async () => {
    const store = fakeStore();
    const seriesId = trackedSeries(store.state);
    store.state.seasons.push({ id: 'season-9', seriesId, seasonNumber: 1 });
    store.state.episodes.push({
      id: 'ep-range',
      seasonId: 'season-9',
      episodeNumber: '5-6',
      title: 'Double Feature',
      airDate: null,
      stillUrl: null,
      mediaItemId: 'mi-5',
      filePath: '/tv/bb/s01e05e06.mkv',
    });
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(
        metadataSeries({ seasons: [{ seasonNumber: 1, episodeCount: 3 }] }),
      ),
      getSeasonEpisodes: vi.fn().mockResolvedValue([
        metadataEpisode({ episodeNumber: 5 }),
        metadataEpisode({ episodeNumber: 6 }),
        metadataEpisode({ episodeNumber: 7, title: 'Seven' }),
      ]),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.episodesSkipped).toBe(2);
    expect(summary.episodesCreated).toBe(1);
    expect(store.state.episodes.map((row) => row.episodeNumber)).toEqual(['5-6', '7']);
  });

  it('marks every episode it creates with provider provenance (#131)', async () => {
    const store = fakeStore();
    trackedSeries(store.state);
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(
        metadataSeries({ seasons: [{ seasonNumber: 1, episodeCount: 2 }] }),
      ),
      getSeasonEpisodes: vi.fn().mockResolvedValue([
        metadataEpisode({ episodeNumber: 1 }),
        metadataEpisode({ episodeNumber: 2 }),
      ]),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.episodesCreated).toBe(2);
    expect(store.state.episodes.map((row) => row.providerCreated)).toEqual([true, true]);
  });

  it('counts a series the provider no longer knows as a failure', async () => {
    const store = fakeStore();
    store.state.series.push(
      { id: 'series-gone', title: 'Gone', tmdbId: 111, monitored: true },
      { id: 'series-ok', title: 'Ok', tmdbId: 222, monitored: true },
    );
    const provider = fakeProvider({
      getSeries: vi.fn(async (tmdbId: number) =>
        tmdbId === 111 ? null : metadataSeries({ tmdbId: 222, seasons: [] }),
      ),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary).toMatchObject({ seriesRefreshed: 1, seriesFailed: 1 });
  });

  it('isolates one series failure and keeps refreshing the rest', async () => {
    const store = fakeStore();
    store.state.series.push(
      { id: 'series-a', title: 'A', tmdbId: 111, monitored: true },
      { id: 'series-b', title: 'B', tmdbId: 222, monitored: true },
    );
    const provider = fakeProvider({
      getSeries: vi.fn(async (tmdbId: number) => {
        if (tmdbId === 111) throw new TvMetadataError('timeout');
        return metadataSeries({ tmdbId: 222, seasons: [] });
      }),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary).toMatchObject({ seriesRefreshed: 1, seriesFailed: 1 });
  });

  it('lets non-provider errors fail the job loudly', async () => {
    const store = fakeStore();
    trackedSeries(store.state);
    const provider = fakeProvider({
      getSeries: vi.fn().mockRejectedValue(new Error('bug in the store')),
    });

    await expect(runTvMetadataRefresh(store, provider)).rejects.toThrow('bug in the store');
  });

  it('never searches or refreshes unmonitored series, matched or not (#107)', async () => {
    const store = fakeStore();
    store.state.series.push(
      { id: 'series-unmonitored', title: 'Quiet', tmdbId: 333, monitored: false },
      { id: 'series-unmonitored-titleless', title: 'Quieter', tmdbId: null, monitored: false },
    );
    const provider = fakeProvider();

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary).toEqual({
      seriesRefreshed: 0,
      seriesFailed: 0,
      seriesMetadataUpdated: 0,
      seriesMatched: 0,
      seriesUnresolved: 0,
      seasonsCreated: 0,
      episodesCreated: 0,
      episodesUpdated: 0,
      episodesSkipped: 0,
      episodesPurged: 0,
    });
    expect(provider.searchSeries).not.toHaveBeenCalled();
    expect(provider.getSeries).not.toHaveBeenCalled();
  });

  it('is idempotent: a second run updates instead of duplicating', async () => {
    const store = fakeStore();
    trackedSeries(store.state);
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(metadataSeries()),
      getSeasonEpisodes: vi.fn().mockResolvedValue([metadataEpisode({ episodeNumber: 1 })]),
    });

    const first = await runTvMetadataRefresh(store, provider);
    const second = await runTvMetadataRefresh(store, provider);

    expect(first.episodesCreated).toBe(1);
    expect(second.episodesCreated).toBe(0);
    expect(second.episodesUpdated).toBe(1);
    expect(store.state.episodes).toHaveLength(1);
  });
});

describe('pickUnambiguousMatch (issue #107)', () => {
  it('adopts a single hit even when its title differs', () => {
    expect(pickUnambiguousMatch('Inside Job', [searchHit(97727, 'Inside Job')])).toBe(97727);
    expect(pickUnambiguousMatch('Show', [searchHit(5, 'The Show')])).toBe(5);
  });

  it('prefers the one exact title among several hits, case- and space-insensitively', () => {
    const hits = [searchHit(1, 'Show A'), searchHit(97727, ' INSIDE JOB '), searchHit(2, 'Show B')];
    expect(pickUnambiguousMatch(' inside job ', hits)).toBe(97727);
  });

  it('leaves no-hit, multi-candidate and multi-exact-title sets unmatched', () => {
    expect(pickUnambiguousMatch('Nothing', [])).toBeNull();
    expect(pickUnambiguousMatch('Show', [searchHit(1, 'Show A'), searchHit(2, 'Show B')])).toBeNull();
    expect(
      pickUnambiguousMatch('Show', [searchHit(1, 'show'), searchHit(2, 'SHOW')]),
    ).toBeNull();
  });
});

describe('title-only auto-matching in the refresh run (issue #107)', () => {
  it('adopts an unambiguous match and refreshes the series in the same run', async () => {
    const store = fakeStore();
    store.state.series.push({
      id: 'series-tmdb',
      title: 'Inside Job',
      tmdbId: null,
      monitored: true,
    });
    const provider = fakeProvider({
      searchSeries: vi.fn().mockResolvedValue([searchHit(97727, 'Inside Job')]),
      getSeries: vi.fn().mockResolvedValue(
        metadataSeries({ tmdbId: 97727, title: 'Inside Job', seasons: [] }),
      ),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.seriesMatched).toBe(1);
    expect(summary.seriesUnresolved).toBe(0);
    // The adopted id is picked up by the sweep in the same run.
    expect(summary.seriesRefreshed).toBe(1);
    expect(store.state.series[0]?.tmdbId).toBe(97727);
    expect(provider.searchSeries).toHaveBeenCalledWith('Inside Job');
    expect(provider.getSeries).toHaveBeenCalledWith(97727);
  });

  it('leaves an ambiguous hit set unmatched and never refreshes it', async () => {
    const store = fakeStore();
    store.state.series.push({ id: 'series-amb', title: 'Show', tmdbId: null, monitored: true });
    const provider = fakeProvider({
      searchSeries: vi.fn().mockResolvedValue([searchHit(1, 'Show A'), searchHit(2, 'Show B')]),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary).toMatchObject({ seriesMatched: 0, seriesUnresolved: 1, seriesRefreshed: 0 });
    expect(store.state.series[0]?.tmdbId).toBeNull();
    expect(provider.getSeries).not.toHaveBeenCalled();
  });

  it('counts an adoption conflict as unresolved and keeps the holder untouched', async () => {
    const store = fakeStore();
    store.state.series.push(
      { id: 'series-holder', title: 'Breaking Bad', tmdbId: 1396, monitored: true },
      { id: 'series-dup', title: 'Breaking Bad', tmdbId: null, monitored: true },
    );
    const provider = fakeProvider({
      searchSeries: vi.fn().mockResolvedValue([searchHit(1396, 'Breaking Bad')]),
      getSeries: vi.fn().mockResolvedValue(metadataSeries({ seasons: [] })),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.seriesMatched).toBe(0);
    expect(summary.seriesUnresolved).toBe(1);
    expect(store.state.series.find((row) => row.id === 'series-dup')?.tmdbId).toBeNull();
    // The holder is unaffected and still refreshes normally.
    expect(summary.seriesRefreshed).toBe(1);
  });

  it('counts a search failure as unresolved and keeps matching the rest', async () => {
    const store = fakeStore();
    store.state.series.push(
      { id: 'series-fail', title: 'Bad', tmdbId: null, monitored: true },
      { id: 'series-ok', title: 'Fine', tmdbId: null, monitored: true },
    );
    const provider = fakeProvider({
      searchSeries: vi.fn(async (query: string) => {
        if (query === 'Bad') {
          throw new TvMetadataError('rate_limited');
        }
        return [searchHit(5, 'Fine')];
      }),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary).toMatchObject({ seriesMatched: 1, seriesUnresolved: 1 });
    expect(store.state.series.find((row) => row.id === 'series-ok')?.tmdbId).toBe(5);
  });

  it('lets non-provider search errors fail the job loudly', async () => {
    const store = fakeStore();
    store.state.series.push({ id: 'series-bug', title: 'T', tmdbId: null, monitored: true });
    const provider = fakeProvider({
      searchSeries: vi.fn().mockRejectedValue(new Error('bug in the store')),
    });

    await expect(runTvMetadataRefresh(store, provider)).rejects.toThrow('bug in the store');
  });

  it('matches each title-only series at most once across runs', async () => {
    const store = fakeStore();
    store.state.series.push({
      id: 'series-once',
      title: 'Once',
      tmdbId: null,
      monitored: true,
    });
    const provider = fakeProvider({
      searchSeries: vi.fn().mockResolvedValue([searchHit(7, 'Once')]),
      getSeries: vi.fn().mockResolvedValue(metadataSeries({ tmdbId: 7, seasons: [] })),
    });

    const first = await runTvMetadataRefresh(store, provider);
    const second = await runTvMetadataRefresh(store, provider);

    expect(first).toMatchObject({ seriesMatched: 1 });
    // The second run sees an identified series: no search, no re-adoption.
    expect(second).toMatchObject({ seriesMatched: 0, seriesUnresolved: 0 });
    expect(provider.searchSeries).toHaveBeenCalledTimes(1);
  });
});

describe('series-metadata backfill (issue #123)', () => {
  it('writes the series-level fields the provider reports', async () => {
    const store = fakeStore();
    trackedSeries(store.state);
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(
        metadataSeries({
          posterUrl: 'https://image.invalid/poster.jpg',
          overview: 'Chemistry is the catalyst.',
          network: 'AMC',
          seasons: [],
        }),
      ),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.seriesMetadataUpdated).toBe(1);
    expect(store.state.seriesUpdates).toEqual([
      {
        id: 'series-1',
        values: {
          posterUrl: 'https://image.invalid/poster.jpg',
          overview: 'Chemistry is the catalyst.',
          status: 'Returning Series',
          network: 'AMC',
          firstAiredAt: new Date('2008-01-20T00:00:00.000Z'),
        },
      },
    ]);
  });

  it('never erases with nulls and never writes the series title', async () => {
    const store = fakeStore();
    trackedSeries(store.state);
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(
        metadataSeries({
          posterUrl: null,
          overview: null,
          status: null,
          network: null,
          firstAiredAt: null,
          // The import engine owns the title — the backfill must not touch it.
          title: 'Better Call Saul',
          seasons: [],
        }),
      ),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.seriesMetadataUpdated).toBe(0);
    expect(store.state.seriesUpdates).toEqual([]);
    expect(store.state.series[0]?.title).toBe('Breaking Bad');
  });

  it('skips a calendar-invalid firstAiredAt but still writes the rest', async () => {
    const store = fakeStore();
    trackedSeries(store.state);
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(
        metadataSeries({ firstAiredAt: '2026-02-30', seasons: [] }),
      ),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.seriesMetadataUpdated).toBe(1);
    expect(store.state.seriesUpdates[0]?.values).toEqual({ status: 'Returning Series' });
  });

  it('backfills a series adopted earlier in the same run (#107 → #123)', async () => {
    const store = fakeStore();
    store.state.series.push({
      id: 'series-new',
      title: 'Inside Job',
      tmdbId: null,
      monitored: true,
    });
    const provider = fakeProvider({
      searchSeries: vi.fn().mockResolvedValue([searchHit(97727, 'Inside Job')]),
      getSeries: vi.fn().mockResolvedValue(
        metadataSeries({
          tmdbId: 97727,
          title: 'Inside Job',
          posterUrl: 'https://image.invalid/p.jpg',
          seasons: [],
        }),
      ),
    });

    const summary = await runTvMetadataRefresh(store, provider);

    expect(summary.seriesMatched).toBe(1);
    expect(summary.seriesMetadataUpdated).toBe(1);
    expect(store.state.seriesUpdates[0]?.id).toBe('series-new');
    expect(store.state.seriesUpdates[0]?.values.posterUrl).toBe('https://image.invalid/p.jpg');
  });

  it('is idempotent: a second run rewrites the same values, not new ones', async () => {
    const store = fakeStore();
    trackedSeries(store.state);
    const provider = fakeProvider({
      getSeries: vi.fn().mockResolvedValue(
        metadataSeries({ posterUrl: 'https://image.invalid/p.jpg', seasons: [] }),
      ),
    });

    const first = await runTvMetadataRefresh(store, provider);
    const second = await runTvMetadataRefresh(store, provider);

    expect(first.seriesMetadataUpdated).toBe(1);
    expect(second.seriesMetadataUpdated).toBe(1);
    expect(store.state.seriesUpdates).toHaveLength(2);
    expect(store.state.seriesUpdates[1]?.values).toEqual(store.state.seriesUpdates[0]?.values);
  });
});