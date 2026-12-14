import { describe, expect, it, vi } from 'vitest';
import type { MovieFileQuality } from '@mediarr/shared';
import { runMovieRegrade } from './regrade.js';
import type { MovieRegradeRow, MovieRegradeStore } from './regrade-store.js';

interface FakeState {
  rows: MovieRegradeRow[];
  /** Ids passed to updateMovieQuality, in call order. */
  updates: Array<{ id: string; quality: MovieFileQuality }>;
}

function fakeStore(state: Partial<FakeState> = {}): MovieRegradeStore & { state: FakeState } {
  const full: FakeState = { rows: [], updates: [], ...state };
  const store: MovieRegradeStore & { state: FakeState } = {
    state: full,
    listMoviesWithFile: vi.fn(async () => full.rows),
    updateMovieQuality: vi.fn(async (id: string, quality: MovieFileQuality) => {
      full.updates.push({ id, quality });
      const row = full.rows.find((candidate) => candidate.id === id);
      if (row) {
        row.quality = quality;
      }
    }),
  };
  return store;
}

function row(id: string, filePath: string, quality: MovieFileQuality | null = null): MovieRegradeRow {
  return { id, filePath, quality };
}

describe('runMovieRegrade', () => {
  it('grades previously ungraded scene-named files', async () => {
    const store = fakeStore({
      rows: [row('movie-1', '/movies/The Matrix 1999 1080p WEB-DL.mkv')],
    });
    const summary = await runMovieRegrade(store);

    expect(summary).toEqual({ moviesScanned: 1, moviesUpdated: 1, unparseable: 0 });
    expect(store.state.updates).toEqual([
      { id: 'movie-1', quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' } },
    ]);
  });

  it('leaves already-correct rows untouched (idempotent)', async () => {
    const store = fakeStore({
      rows: [
        row('movie-1', '/movies/The Matrix 1999 1080p WEB-DL.mkv', {
          resolution: '1080p',
          source: 'web',
          gradedFrom: 'filename',
        }),
      ],
    });
    const summary = await runMovieRegrade(store);

    expect(summary).toEqual({ moviesScanned: 1, moviesUpdated: 0, unparseable: 0 });
    expect(store.updateMovieQuality).not.toHaveBeenCalled();
  });

  it('corrects a stale stored quality when the file changed', async () => {
    const store = fakeStore({
      rows: [
        row('movie-1', '/movies/The Matrix 1999 720p HDTV.mkv', {
          resolution: '1080p',
          source: 'web',
          gradedFrom: 'filename',
        }),
      ],
    });
    const summary = await runMovieRegrade(store);

    expect(summary.moviesUpdated).toBe(1);
    expect(store.state.updates).toEqual([
      { id: 'movie-1', quality: { resolution: '720p', source: 'hdtv', gradedFrom: 'filename' } },
    ]);
  });

  it('never guesses or clears unparseable filenames', async () => {
    const store = fakeStore({
      rows: [
        // Never graded, no tokens: stays null.
        row('movie-1', '/movies/The Matrix 1999.mkv'),
        // One-sided tokens: still no grade.
        row('movie-2', '/movies/The Matrix 1999 1080p.mkv'),
        // Previously graded but the file is now unparseable: left as-is,
        // never cleared on a guess.
        row('movie-3', '/movies/renamed-file.mkv', {
          resolution: '480p',
          source: 'dvd',
          gradedFrom: 'filename',
        }),
      ],
    });
    const summary = await runMovieRegrade(store);

    expect(summary).toEqual({ moviesScanned: 3, moviesUpdated: 0, unparseable: 3 });
    expect(store.updateMovieQuality).not.toHaveBeenCalled();
    expect(store.state.rows.map((r) => r.quality)).toEqual([
      null,
      null,
      { resolution: '480p', source: 'dvd', gradedFrom: 'filename' },
    ]);
  });

  it('reports an empty library as a zeroed summary', async () => {
    const summary = await runMovieRegrade(fakeStore());
    expect(summary).toEqual({ moviesScanned: 0, moviesUpdated: 0, unparseable: 0 });
  });
});