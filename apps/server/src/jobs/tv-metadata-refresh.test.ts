import { describe, expect, it, vi } from 'vitest';
import type { TvMetadataProvider } from '@mediarr/module-tv';
import type { TvRefreshStore } from '@mediarr/module-tv';
import { runTvMetadataRefreshJob } from './tv-metadata-refresh.js';

function fakeStore(): TvRefreshStore {
  return {
    listMonitoredIdentifiedSeries: vi.fn().mockResolvedValue([]),
    listUnmatchedMonitoredSeries: vi.fn().mockResolvedValue([]),
    adoptSeriesTmdbId: vi.fn().mockResolvedValue(true),
    findSeason: vi.fn().mockResolvedValue(null),
    createSeason: vi.fn().mockResolvedValue({ id: 'season-1' }),
    listEpisodes: vi.fn().mockResolvedValue([]),
    updateEpisodeMetadata: vi.fn().mockResolvedValue(undefined),
    insertEpisode: vi.fn().mockResolvedValue(undefined),
    purgeStaleProviderEpisodes: vi.fn().mockResolvedValue(0),
    updateSeriesMetadata: vi.fn().mockResolvedValue(undefined),
  };
}

function fakeProvider(): TvMetadataProvider {
  return {
    searchSeries: vi.fn().mockResolvedValue([]),
    getSeries: vi.fn().mockResolvedValue(null),
    getSeasonEpisodes: vi.fn().mockResolvedValue([]),
  };
}

describe('runTvMetadataRefreshJob', () => {
  it('reports provider_not_configured without touching the store', async () => {
    const store = fakeStore();
    const result = await runTvMetadataRefreshJob(store, null);

    expect(result).toEqual({ status: 'provider_not_configured' });
    expect(store.listMonitoredIdentifiedSeries).not.toHaveBeenCalled();
  });

  it('runs the refresh and returns its summary', async () => {
    const store = fakeStore();
    const result = await runTvMetadataRefreshJob(store, fakeProvider());

    expect(result.status).toBe('refreshed');
    if (result.status !== 'refreshed') return;
    expect(result.summary).toMatchObject({ seriesRefreshed: 0, seriesFailed: 0 });
    expect(store.listMonitoredIdentifiedSeries).toHaveBeenCalledTimes(1);
  });
});