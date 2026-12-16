import { describe, expect, it, vi } from 'vitest';
import type { MusicFileQuality } from '@mediarr/shared';
import { runMusicRegrade } from './regrade.js';
import type { MusicRegradeRow, MusicRegradeStore } from './regrade-store.js';

interface FakeState {
  rows: MusicRegradeRow[];
  /** Ids passed to updateTrackQuality, in call order. */
  updates: Array<{ id: string; quality: MusicFileQuality }>;
}

function fakeStore(state: Partial<FakeState> = {}): MusicRegradeStore & { state: FakeState } {
  const full: FakeState = { rows: [], updates: [], ...state };
  const store: MusicRegradeStore & { state: FakeState } = {
    state: full,
    listMusicTracksWithFile: vi.fn(async () => full.rows),
    updateTrackQuality: vi.fn(async (id: string, quality: MusicFileQuality) => {
      full.updates.push({ id, quality });
      const row = full.rows.find((candidate) => candidate.id === id);
      if (row) {
        row.quality = quality;
      }
    }),
  };
  return store;
}

function row(id: string, filePath: string, quality: MusicFileQuality | null = null): MusicRegradeRow {
  return { id, filePath, quality };
}

describe('runMusicRegrade', () => {
  it('grades previously ungraded files from their extension', async () => {
    const store = fakeStore({
      rows: [row('track-1', '/data/media/music/The Beatles - Please Please Me - 01 - Love Me Do.mp3')],
    });
    const summary = await runMusicRegrade(store);

    expect(summary).toEqual({ tracksScanned: 1, tracksUpdated: 1, unparseable: 0 });
    expect(store.state.updates).toEqual([
      { id: 'track-1', quality: { format: 'mp3', bitrateKbps: null, gradedFrom: 'filename' } },
    ]);
  });

  it('leaves already-correct rows untouched (idempotent)', async () => {
    const store = fakeStore({
      rows: [
        row('track-1', '/data/media/music/album/01 - Song.flac', {
          format: 'flac',
          bitrateKbps: null,
          gradedFrom: 'filename',
        }),
      ],
    });
    const summary = await runMusicRegrade(store);

    expect(summary).toEqual({ tracksScanned: 1, tracksUpdated: 0, unparseable: 0 });
    expect(store.updateTrackQuality).not.toHaveBeenCalled();
  });

  it('corrects a stale stored quality when the file changed', async () => {
    const store = fakeStore({
      rows: [
        row('track-1', '/data/media/music/renamed/01 - Song.mp3', {
          format: 'flac',
          bitrateKbps: null,
          gradedFrom: 'filename',
        }),
      ],
    });
    const summary = await runMusicRegrade(store);

    expect(summary.tracksUpdated).toBe(1);
    expect(store.state.updates).toEqual([
      { id: 'track-1', quality: { format: 'mp3', bitrateKbps: null, gradedFrom: 'filename' } },
    ]);
  });

  it('picks up an explicit bitrate token when the file carries one', async () => {
    const store = fakeStore({
      rows: [
        row('track-1', '/data/media/music/album/01 - Song 320kbps.mp3', {
          format: 'mp3',
          bitrateKbps: null,
          gradedFrom: 'filename',
        }),
      ],
    });
    const summary = await runMusicRegrade(store);

    expect(summary.tracksUpdated).toBe(1);
    expect(store.state.updates).toEqual([
      { id: 'track-1', quality: { format: 'mp3', bitrateKbps: 320, gradedFrom: 'filename' } },
    ]);
  });

  it('never guesses or clears unparseable filenames', async () => {
    const store = fakeStore({
      rows: [
        // Unknown extension: never graded into a format.
        row('track-1', '/data/media/music/album/01 - Song.xyz'),
        // No extension at all.
        row('track-2', '/data/media/music/album/renamed-file'),
        // Previously graded but the file is now unparseable: left as-is,
        // never cleared on a guess.
        row('track-3', '/data/media/music/album/renamed-file-2', {
          format: 'mp3',
          bitrateKbps: 128,
          gradedFrom: 'filename',
        }),
      ],
    });
    const summary = await runMusicRegrade(store);

    expect(summary).toEqual({ tracksScanned: 3, tracksUpdated: 0, unparseable: 3 });
    expect(store.updateTrackQuality).not.toHaveBeenCalled();
    expect(store.state.rows.map((r) => r.quality)).toEqual([
      null,
      null,
      { format: 'mp3', bitrateKbps: 128, gradedFrom: 'filename' },
    ]);
  });

  it('reports an empty library as a zeroed summary', async () => {
    const summary = await runMusicRegrade(fakeStore());
    expect(summary).toEqual({ tracksScanned: 0, tracksUpdated: 0, unparseable: 0 });
  });
});