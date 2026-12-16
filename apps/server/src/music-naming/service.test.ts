import { describe, expect, it } from 'vitest';
import { MUSIC_NAMING_DEFAULT_FORMAT } from '@mediarr/shared';
import { createMusicNamingService, MusicNamingError } from './service.js';
import type { MusicNamingPreviewRow, MusicNamingStore } from './store.js';

/** In-memory stand-in so naming logic is testable without a live Postgres. */
function createFakeStore(state: {
  format?: string | null;
  previewRow?: MusicNamingPreviewRow | null;
} = {}): MusicNamingStore & { written: string[] } {
  const full = {
    format: state.format ?? null,
    previewRow: state.previewRow ?? null,
  };
  const written: string[] = [];
  return {
    written,
    async getFormat() {
      return full.format;
    },
    async setFormat(format) {
      full.format = format;
      written.push(format);
    },
    async getTrackPreviewRow() {
      return full.previewRow;
    },
  };
}

const TRACK_ROW: MusicNamingPreviewRow = {
  trackId: '33333333-3333-4333-8333-333333333333',
  artistName: 'The Beatles',
  albumTitle: 'Please Please Me',
  year: 1963,
  trackNumber: 1,
  title: 'Love Me Do',
  artistPath: '/data/media/music/The Beatles',
};

async function expectError(promise: Promise<unknown>, status: number, code: string) {
  // Resolving instead of rejecting must fail the test, not pass silently.
  let caught: unknown;
  await promise.then(
    () => {
      caught = null;
    },
    (error: unknown) => {
      caught = error;
    },
  );
  expect(caught).toBeInstanceOf(MusicNamingError);
  const namingError = caught as MusicNamingError;
  expect(namingError.status).toBe(status);
  expect(namingError.code).toBe(code);
  return namingError;
}

describe('createMusicNamingService — format config', () => {
  it('falls back to the default format until one is stored', async () => {
    const service = createMusicNamingService({ store: createFakeStore() });
    expect(await service.getFormat()).toEqual({ format: MUSIC_NAMING_DEFAULT_FORMAT });
  });

  it('returns the stored format once set', async () => {
    const store = createFakeStore();
    const service = createMusicNamingService({ store });
    expect(await service.setFormat('{artist}')).toEqual({ format: '{artist}' });
    expect(store.written).toEqual(['{artist}']);
    expect(await service.getFormat()).toEqual({ format: '{artist}' });
  });

  it('trims before storing', async () => {
    const service = createMusicNamingService({ store: createFakeStore() });
    expect(await service.setFormat('  {artist}  ')).toEqual({ format: '{artist}' });
  });

  it('rejects unknown placeholders with 400 and the offending tokens', async () => {
    const service = createMusicNamingService({ store: createFakeStore() });
    const error = await expectError(
      service.setFormat('{artist} - {isrc}'),
      400,
      'invalid_format',
    );
    expect(error.reason).toBe('unknown_placeholder');
    expect(error.unknownPlaceholders).toEqual(['{isrc}']);
  });

  it('rejects over-long formats with 400 too_long', async () => {
    const service = createMusicNamingService({ store: createFakeStore() });
    const error = await expectError(
      service.setFormat(`${'{artist}'}${'x'.repeat(200)}`),
      400,
      'invalid_format',
    );
    expect(error.reason).toBe('too_long');
    expect(error.unknownPlaceholders).toBeUndefined();
  });
});

describe('createMusicNamingService — preview', () => {
  it('renders the filename and artist-folder path for an assigned artist', async () => {
    const service = createMusicNamingService({
      store: createFakeStore({ previewRow: TRACK_ROW }),
    });
    expect(await service.preview(TRACK_ROW.trackId)).toEqual({
      trackId: TRACK_ROW.trackId,
      fileName: 'The Beatles - Please Please Me - 01 - Love Me Do',
      path: '/data/media/music/The Beatles/The Beatles - Please Please Me - 01 - Love Me Do',
    });
  });

  it('previews an unassigned artist as the bare filename', async () => {
    const service = createMusicNamingService({
      store: createFakeStore({ previewRow: { ...TRACK_ROW, artistPath: null } }),
    });
    const preview = await service.preview(TRACK_ROW.trackId);
    expect(preview.fileName).toBe('The Beatles - Please Please Me - 01 - Love Me Do');
    expect(preview.path).toBeNull();
  });

  it('uses the stored format when one exists', async () => {
    const store = createFakeStore({ previewRow: { ...TRACK_ROW, year: null } });
    const service = createMusicNamingService({ store });
    await service.setFormat('{title}');
    expect((await service.preview(TRACK_ROW.trackId)).fileName).toBe('Love Me Do');
  });

  it('renders missing values as the empty string — never guessed', async () => {
    const service = createMusicNamingService({
      store: createFakeStore({
        previewRow: { ...TRACK_ROW, year: null, trackNumber: null, title: null, artistPath: null },
      }),
    });
    // The default format keeps its separators — literal, predictable.
    expect((await service.preview(TRACK_ROW.trackId)).fileName).toBe(
      'The Beatles - Please Please Me -  - ',
    );
  });

  it('404s on an unknown track', async () => {
    const service = createMusicNamingService({ store: createFakeStore() });
    await expectError(service.preview(TRACK_ROW.trackId), 404, 'track_not_found');
  });

  it('renders a format override live without storing it', async () => {
    const store = createFakeStore({ previewRow: TRACK_ROW });
    const service = createMusicNamingService({ store });
    const preview = await service.preview(TRACK_ROW.trackId, '{artist} [{year}]');
    expect(preview.fileName).toBe('The Beatles [1963]');
    expect(preview.path).toBe('/data/media/music/The Beatles/The Beatles [1963]');
    expect(store.written).toEqual([]);
  });

  it('lets the override win over a stored format', async () => {
    const store = createFakeStore({ previewRow: TRACK_ROW });
    const service = createMusicNamingService({ store });
    await service.setFormat('{year}');
    expect((await service.preview(TRACK_ROW.trackId, '{artist}')).fileName).toBe('The Beatles');
  });

  it('validates the override exactly like a stored format', async () => {
    const service = createMusicNamingService({
      store: createFakeStore({ previewRow: TRACK_ROW }),
    });
    const error = await expectError(
      service.preview(TRACK_ROW.trackId, '{artist} - {isrc}'),
      400,
      'invalid_format',
    );
    expect(error.reason).toBe('unknown_placeholder');
    expect(error.unknownPlaceholders).toEqual(['{isrc}']);
  });

  it('rejects an invalid override before looking the track up', async () => {
    const service = createMusicNamingService({ store: createFakeStore() });
    await expectError(service.preview(TRACK_ROW.trackId, '  '), 400, 'invalid_format');
  });
});