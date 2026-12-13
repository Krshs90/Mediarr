import { describe, expect, it } from 'vitest';
import { TvSeriesError, createTvSeriesService } from './service.js';
import type { TvSeriesAdminRow, TvSeriesAdminStore } from './store.js';

function fakeStore(): TvSeriesAdminStore & { state: Map<string, TvSeriesAdminRow> } {
  const state = new Map<string, TvSeriesAdminRow>();
  return {
    state,
    async getSeries(id) {
      return state.get(id) ?? null;
    },
    async setMonitored(id, monitored) {
      const row = state.get(id);
      if (row === undefined) return false;
      state.set(id, { ...row, monitored });
      return true;
    },
    // Mirrors the real store's #107 contract: conflict-checked adoption
    // guarded by "still title-only", so the conflict branches below behave
    // like production.
    async adoptSeriesTmdbId(id, tmdbId) {
      const target = state.get(id);
      if (target === undefined || target.tmdbId !== null) return false;
      for (const [otherId, row] of state) {
        if (otherId !== id && row.tmdbId === tmdbId) return false;
      }
      state.set(id, { ...target, tmdbId });
      return true;
    },
    // Mirrors the real store's #131 contract: the guarded swap declines
    // when the match changed under us, and the unique index makes a
    // replacement onto a held id a conflict. The purge/reset side effects
    // are invisible at this level.
    async replaceTmdbId(id, oldTmdbId, newTmdbId) {
      const target = state.get(id);
      if (target === undefined || target.tmdbId !== oldTmdbId) {
        return { status: 'stale' };
      }
      for (const [otherId, row] of state) {
        if (otherId !== id && row.tmdbId === newTmdbId) {
          return { status: 'conflict' };
        }
      }
      state.set(id, { ...target, tmdbId: newTmdbId });
      return { status: 'replaced', purged: 0, retained: 0 };
    },
  };
}

async function expectError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(TvSeriesError);
    expect((error as TvSeriesError).status).toBe(status);
    expect((error as TvSeriesError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${status} ${code}, but the call resolved`);
}

describe('setSeriesMonitored', () => {
  it('toggles monitoring in both directions and echoes the pair', async () => {
    const store = fakeStore();
    store.state.set('series-1', { id: 'series-1', tmdbId: null, monitored: true });
    const service = createTvSeriesService({ store });

    expect(await service.setSeriesMonitored('series-1', false)).toEqual({
      seriesId: 'series-1',
      monitored: false,
    });
    expect(store.state.get('series-1')?.monitored).toBe(false);

    expect(await service.setSeriesMonitored('series-1', true)).toEqual({
      seriesId: 'series-1',
      monitored: true,
    });
    expect(store.state.get('series-1')?.monitored).toBe(true);
  });

  it('404s on an unknown series', async () => {
    const service = createTvSeriesService({ store: fakeStore() });
    await expectError(service.setSeriesMonitored('series-9', false), 404, 'series_not_found');
  });
});

describe('identifySeriesTmdbId', () => {
  it('adopts a provider id for a title-only series', async () => {
    const store = fakeStore();
    store.state.set('series-1', { id: 'series-1', tmdbId: null, monitored: true });
    const service = createTvSeriesService({ store });

    expect(await service.identifySeriesTmdbId('series-1', 97727)).toEqual({
      seriesId: 'series-1',
      tmdbId: 97727,
      purged: 0,
      retained: 0,
    });
    expect(store.state.get('series-1')?.tmdbId).toBe(97727);
  });

  it('is a no-op success when the series already carries the same id', async () => {
    const store = fakeStore();
    store.state.set('series-1', { id: 'series-1', tmdbId: 97727, monitored: true });
    const service = createTvSeriesService({ store });

    expect(await service.identifySeriesTmdbId('series-1', 97727)).toEqual({
      seriesId: 'series-1',
      tmdbId: 97727,
      purged: 0,
      retained: 0,
    });
    expect(store.state.get('series-1')?.tmdbId).toBe(97727);
  });

  it('409 already_matched when the series is linked to a different provider id', async () => {
    const store = fakeStore();
    store.state.set('series-1', { id: 'series-1', tmdbId: 1396, monitored: true });
    const service = createTvSeriesService({ store });

    await expectError(service.identifySeriesTmdbId('series-1', 97727), 409, 'already_matched');
    expect(store.state.get('series-1')?.tmdbId).toBe(1396);
  });

  it('409 tmdb_id_conflict when another series holds the id', async () => {
    const store = fakeStore();
    store.state.set('series-holder', { id: 'series-holder', tmdbId: 97727, monitored: true });
    store.state.set('series-dup', { id: 'series-dup', tmdbId: null, monitored: true });
    const service = createTvSeriesService({ store });

    await expectError(service.identifySeriesTmdbId('series-dup', 97727), 409, 'tmdb_id_conflict');
    expect(store.state.get('series-dup')?.tmdbId).toBeNull();
    expect(store.state.get('series-holder')?.tmdbId).toBe(97727);
  });

  it('404s on an unknown series', async () => {
    const service = createTvSeriesService({ store: fakeStore() });
    await expectError(service.identifySeriesTmdbId('series-9', 97727), 404, 'series_not_found');
  });

  it('treats a concurrent same-id adoption as success', async () => {
    const store = fakeStore();
    store.state.set('series-1', { id: 'series-1', tmdbId: null, monitored: true });
    // A concurrent writer lands the same id between the check and the
    // guarded write: the guarded update declines, the state is already right.
    store.adoptSeriesTmdbId = async () => {
      store.state.set('series-1', { id: 'series-1', tmdbId: 97727, monitored: true });
      return false;
    };
    const service = createTvSeriesService({ store });

    expect(await service.identifySeriesTmdbId('series-1', 97727)).toEqual({
      seriesId: 'series-1',
      tmdbId: 97727,
      purged: 0,
      retained: 0,
    });
  });

  it('classifies a concurrent different-id adoption as already_matched', async () => {
    const store = fakeStore();
    store.state.set('series-1', { id: 'series-1', tmdbId: null, monitored: true });
    store.adoptSeriesTmdbId = async () => {
      store.state.set('series-1', { id: 'series-1', tmdbId: 555, monitored: true });
      return false;
    };
    const service = createTvSeriesService({ store });

    await expectError(service.identifySeriesTmdbId('series-1', 97727), 409, 'already_matched');
  });
});

describe('identifySeriesTmdbId — replacement (#131)', () => {
  it('replaces a wrong match with explicit intent and passes the purge counts through', async () => {
    const store = fakeStore();
    store.state.set('series-1', { id: 'series-1', tmdbId: 1396, monitored: true });
    // The real store purges file-less provider rows and counts them; the
    // override stands in for those side effects.
    store.replaceTmdbId = async () => {
      store.state.set('series-1', { id: 'series-1', tmdbId: 97727, monitored: true });
      return { status: 'replaced', purged: 4, retained: 1 };
    };
    const service = createTvSeriesService({ store });

    expect(await service.identifySeriesTmdbId('series-1', 97727, true)).toEqual({
      seriesId: 'series-1',
      tmdbId: 97727,
      purged: 4,
      retained: 1,
    });
    expect(store.state.get('series-1')?.tmdbId).toBe(97727);
  });

  it('409 tmdb_id_conflict when another series holds the replacement id', async () => {
    const store = fakeStore();
    store.state.set('series-holder', { id: 'series-holder', tmdbId: 97727, monitored: true });
    store.state.set('series-1', { id: 'series-1', tmdbId: 1396, monitored: true });
    const service = createTvSeriesService({ store });

    await expectError(
      service.identifySeriesTmdbId('series-1', 97727, true),
      409,
      'tmdb_id_conflict',
    );
    expect(store.state.get('series-1')?.tmdbId).toBe(1396);
    expect(store.state.get('series-holder')?.tmdbId).toBe(97727);
  });

  it('keeps the same-id no-op even with replace', async () => {
    const store = fakeStore();
    store.state.set('series-1', { id: 'series-1', tmdbId: 97727, monitored: true });
    const service = createTvSeriesService({ store });

    expect(await service.identifySeriesTmdbId('series-1', 97727, true)).toEqual({
      seriesId: 'series-1',
      tmdbId: 97727,
      purged: 0,
      retained: 0,
    });
    expect(store.state.get('series-1')?.tmdbId).toBe(97727);
  });

  it('adopts normally when replace lands on a title-only series', async () => {
    const store = fakeStore();
    store.state.set('series-1', { id: 'series-1', tmdbId: null, monitored: true });
    const service = createTvSeriesService({ store });

    expect(await service.identifySeriesTmdbId('series-1', 97727, true)).toEqual({
      seriesId: 'series-1',
      tmdbId: 97727,
      purged: 0,
      retained: 0,
    });
    expect(store.state.get('series-1')?.tmdbId).toBe(97727);
  });

  it('classifies a concurrent same-id replacement as success', async () => {
    const store = fakeStore();
    store.state.set('series-1', { id: 'series-1', tmdbId: 1396, monitored: true });
    // A concurrent replacement lands the same id between the read and the
    // guarded swap: the swap declines, the state is already right.
    store.replaceTmdbId = async () => {
      store.state.set('series-1', { id: 'series-1', tmdbId: 97727, monitored: true });
      return { status: 'stale' };
    };
    const service = createTvSeriesService({ store });

    expect(await service.identifySeriesTmdbId('series-1', 97727, true)).toEqual({
      seriesId: 'series-1',
      tmdbId: 97727,
      purged: 0,
      retained: 0,
    });
  });

  it('classifies a concurrent different-id replacement as already_matched', async () => {
    const store = fakeStore();
    store.state.set('series-1', { id: 'series-1', tmdbId: 1396, monitored: true });
    store.replaceTmdbId = async () => {
      store.state.set('series-1', { id: 'series-1', tmdbId: 555, monitored: true });
      return { status: 'stale' };
    };
    const service = createTvSeriesService({ store });

    await expectError(
      service.identifySeriesTmdbId('series-1', 97727, true),
      409,
      'already_matched',
    );
  });
});