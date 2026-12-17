import { describe, expect, it, vi } from 'vitest';
import type { BookFileQuality } from '@mediarr/shared';
import { runBookRegrade } from './regrade.js';
import type { BookRegradeRow, BookRegradeStore } from './regrade-store.js';

interface FakeState {
  rows: BookRegradeRow[];
  /** Ids passed to updateEditionQuality, in call order. */
  updates: Array<{ id: string; quality: BookFileQuality }>;
}

function fakeStore(state: Partial<FakeState> = {}): BookRegradeStore & { state: FakeState } {
  const full: FakeState = { rows: [], updates: [], ...state };
  const store: BookRegradeStore & { state: FakeState } = {
    state: full,
    listBookEditionsWithFile: vi.fn(async () => full.rows),
    updateEditionQuality: vi.fn(async (id: string, quality: BookFileQuality) => {
      full.updates.push({ id, quality });
      const row = full.rows.find((candidate) => candidate.id === id);
      if (row) {
        row.quality = quality;
      }
    }),
  };
  return store;
}

function row(id: string, filePath: string, quality: BookFileQuality | null = null): BookRegradeRow {
  return { id, filePath, quality };
}

describe('runBookRegrade', () => {
  it('grades previously ungraded files from their extension', async () => {
    const store = fakeStore({
      rows: [row('edition-1', '/data/media/books/Andy Weir/Andy Weir - The Martian.mobi')],
    });
    const summary = await runBookRegrade(store);

    expect(summary).toEqual({ editionsScanned: 1, editionsUpdated: 1, unparseable: 0 });
    expect(store.state.updates).toEqual([
      { id: 'edition-1', quality: { format: 'mobi', gradedFrom: 'filename' } },
    ]);
  });

  it('leaves already-correct rows untouched (idempotent)', async () => {
    const store = fakeStore({
      rows: [
        row('edition-1', '/data/media/books/Andy Weir/Andy Weir - The Martian.epub', {
          format: 'epub',
          gradedFrom: 'filename',
        }),
      ],
    });
    const summary = await runBookRegrade(store);

    expect(summary).toEqual({ editionsScanned: 1, editionsUpdated: 0, unparseable: 0 });
    expect(store.updateEditionQuality).not.toHaveBeenCalled();
  });

  it('corrects a stale stored quality when the file changed', async () => {
    const store = fakeStore({
      rows: [
        row('edition-1', '/data/media/books/renamed/Andy Weir - The Martian.epub', {
          format: 'mobi',
          gradedFrom: 'filename',
        }),
      ],
    });
    const summary = await runBookRegrade(store);

    expect(summary.editionsUpdated).toBe(1);
    expect(store.state.updates).toEqual([
      { id: 'edition-1', quality: { format: 'epub', gradedFrom: 'filename' } },
    ]);
  });

  it('maps the .azw alias to azw3 when grading (#45)', async () => {
    const store = fakeStore({
      rows: [
        row('edition-1', '/data/media/books/Kindle/Some Book (2020)/Some Book - Edition.azw'),
      ],
    });
    const summary = await runBookRegrade(store);

    expect(summary.editionsUpdated).toBe(1);
    expect(store.state.updates).toEqual([
      { id: 'edition-1', quality: { format: 'azw3', gradedFrom: 'filename' } },
    ]);
  });

  it('never guesses or clears unparseable filenames', async () => {
    const store = fakeStore({
      rows: [
        // Unknown extension: never graded into a format.
        row('edition-1', '/data/media/books/Andy Weir/Andy Weir - The Martian.xyz'),
        // No extension at all.
        row('edition-2', '/data/media/books/Andy Weir/renamed-file'),
        // Previously graded but the file is now unparseable: left as-is,
        // never cleared on a guess.
        row('edition-3', '/data/media/books/Andy Weir/renamed-file-2', {
          format: 'epub',
          gradedFrom: 'filename',
        }),
      ],
    });
    const summary = await runBookRegrade(store);

    expect(summary).toEqual({ editionsScanned: 3, editionsUpdated: 0, unparseable: 3 });
    expect(store.updateEditionQuality).not.toHaveBeenCalled();
    expect(store.state.rows.map((r) => r.quality)).toEqual([
      null,
      null,
      { format: 'epub', gradedFrom: 'filename' },
    ]);
  });

  it('reports an empty library as a zeroed summary', async () => {
    const summary = await runBookRegrade(fakeStore());
    expect(summary).toEqual({ editionsScanned: 0, editionsUpdated: 0, unparseable: 0 });
  });
});
