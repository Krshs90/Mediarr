import { describe, expect, it } from 'vitest';
import { MovieManagementError, createMovieManagementService } from './service.js';
import type { MovieAdminRow, MovieAdminStore } from './store.js';

function fakeStore(): MovieAdminStore & { state: Map<string, MovieAdminRow> } {
  const state = new Map<string, MovieAdminRow>();
  return {
    state,
    async getMovie(id) {
      return state.get(id) ?? null;
    },
    async setMonitored(id, monitored) {
      const row = state.get(id);
      if (row === undefined) return false;
      state.set(id, { ...row, monitored });
      return true;
    },
    // Mirrors the real store's #38 contract: the unique index makes an id
    // another movie holds a conflict, and the previous-match guard declines
    // a write when the match changed under us. Check order matches the real
    // store (conflict first), so the branches below behave like production.
    async setTmdbId(id, tmdbId, previousTmdbId) {
      for (const [otherId, row] of state) {
        if (otherId !== id && row.tmdbId === tmdbId) {
          return { status: 'conflict' };
        }
      }
      const target = state.get(id);
      if (target === undefined || target.tmdbId !== previousTmdbId) {
        return { status: 'stale' };
      }
      state.set(id, { ...target, tmdbId });
      return { status: 'set' };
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
    expect(error).toBeInstanceOf(MovieManagementError);
    expect((error as MovieManagementError).status).toBe(status);
    expect((error as MovieManagementError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${status} ${code}, but the call resolved`);
}

describe('setMovieMonitored', () => {
  it('toggles monitoring in both directions and echoes the pair', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: null, monitored: true });
    const service = createMovieManagementService({ store });

    expect(await service.setMovieMonitored('movie-1', false)).toEqual({
      movieId: 'movie-1',
      monitored: false,
    });
    expect(store.state.get('movie-1')?.monitored).toBe(false);

    expect(await service.setMovieMonitored('movie-1', true)).toEqual({
      movieId: 'movie-1',
      monitored: true,
    });
    expect(store.state.get('movie-1')?.monitored).toBe(true);
  });

  it('404s on an unknown movie', async () => {
    const service = createMovieManagementService({ store: fakeStore() });
    await expectError(service.setMovieMonitored('movie-9', false), 404, 'movie_not_found');
  });
});

describe('identifyMovieTmdbId', () => {
  it('adopts a provider id for a title-only movie', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: null, monitored: true });
    const service = createMovieManagementService({ store });

    expect(await service.identifyMovieTmdbId('movie-1', 603)).toEqual({
      movieId: 'movie-1',
      tmdbId: 603,
    });
    expect(store.state.get('movie-1')?.tmdbId).toBe(603);
  });

  it('is a no-op success when the movie already carries the same id', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: 603, monitored: true });
    const service = createMovieManagementService({ store });

    expect(await service.identifyMovieTmdbId('movie-1', 603)).toEqual({
      movieId: 'movie-1',
      tmdbId: 603,
    });
    expect(store.state.get('movie-1')?.tmdbId).toBe(603);
  });

  it('replaces a wrong match directly — movies have no replace gate', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: 1396, monitored: true });
    const service = createMovieManagementService({ store });

    expect(await service.identifyMovieTmdbId('movie-1', 603)).toEqual({
      movieId: 'movie-1',
      tmdbId: 603,
    });
    expect(store.state.get('movie-1')?.tmdbId).toBe(603);
  });

  it('409 tmdb_id_conflict when another movie holds the id', async () => {
    const store = fakeStore();
    store.state.set('movie-holder', { id: 'movie-holder', tmdbId: 603, monitored: true });
    store.state.set('movie-dup', { id: 'movie-dup', tmdbId: null, monitored: true });
    const service = createMovieManagementService({ store });

    await expectError(service.identifyMovieTmdbId('movie-dup', 603), 409, 'tmdb_id_conflict');
    expect(store.state.get('movie-dup')?.tmdbId).toBeNull();
    expect(store.state.get('movie-holder')?.tmdbId).toBe(603);
  });

  it('409 tmdb_id_conflict when replacing onto an id another movie holds', async () => {
    const store = fakeStore();
    store.state.set('movie-holder', { id: 'movie-holder', tmdbId: 603, monitored: true });
    store.state.set('movie-1', { id: 'movie-1', tmdbId: 1396, monitored: true });
    const service = createMovieManagementService({ store });

    await expectError(service.identifyMovieTmdbId('movie-1', 603), 409, 'tmdb_id_conflict');
    expect(store.state.get('movie-1')?.tmdbId).toBe(1396);
  });

  it('404s on an unknown movie', async () => {
    const service = createMovieManagementService({ store: fakeStore() });
    await expectError(service.identifyMovieTmdbId('movie-9', 603), 404, 'movie_not_found');
  });

  it('treats a concurrent same-id write as success', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: null, monitored: true });
    // A concurrent writer lands the same id between the read and the
    // guarded write: the write declines, the state is already right.
    store.setTmdbId = async () => {
      store.state.set('movie-1', { id: 'movie-1', tmdbId: 603, monitored: true });
      return { status: 'stale' };
    };
    const service = createMovieManagementService({ store });

    expect(await service.identifyMovieTmdbId('movie-1', 603)).toEqual({
      movieId: 'movie-1',
      tmdbId: 603,
    });
  });

  it('classifies a concurrent different-id write as match_changed', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: null, monitored: true });
    store.setTmdbId = async () => {
      store.state.set('movie-1', { id: 'movie-1', tmdbId: 555, monitored: true });
      return { status: 'stale' };
    };
    const service = createMovieManagementService({ store });

    await expectError(service.identifyMovieTmdbId('movie-1', 603), 409, 'match_changed');
  });

  it('404s when the movie disappears mid-flight', async () => {
    const store = fakeStore();
    store.state.set('movie-1', { id: 'movie-1', tmdbId: null, monitored: true });
    store.setTmdbId = async () => {
      store.state.delete('movie-1');
      return { status: 'stale' };
    };
    const service = createMovieManagementService({ store });

    await expectError(service.identifyMovieTmdbId('movie-1', 603), 404, 'movie_not_found');
  });
});