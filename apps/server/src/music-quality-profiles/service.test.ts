import { describe, expect, it, vi } from 'vitest';
import type { MusicQuality } from '@mediarr/shared';
import {
  createMusicQualityProfileService,
  MusicQualityProfileError,
} from './service.js';
import type { MusicQualityProfileRow, MusicQualityProfileStore } from './store.js';

/** In-memory stand-in so profile validation is testable without a live Postgres. */
function createFakeStore(initial: MusicQualityProfileRow[] = []): MusicQualityProfileStore & {
  artists: Map<string, string | null>;
} {
  const rows = [...initial];
  const artists = new Map<string, string | null>();
  let nextId = 1;
  return {
    artists,
    async list() {
      return [...rows];
    },
    async getById(id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async getByName(name) {
      return rows.find((row) => row.name === name) ?? null;
    },
    async getDefault() {
      return rows.find((row) => row.isDefault) ?? null;
    },
    async insert(row) {
      const created: MusicQualityProfileRow = {
        id: `mup-${nextId++}`,
        name: row.name,
        isDefault: row.isDefault ?? false,
        qualities: row.qualities,
        upgradeAllowed: row.upgradeAllowed,
        createdAt: new Date('2026-12-15T00:00:00Z'),
      };
      rows.push(created);
      return { ...created };
    },
    async update(id, patch) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return null;
      if (patch.name !== undefined) row.name = patch.name;
      if (patch.qualities !== undefined) row.qualities = patch.qualities;
      if (patch.upgradeAllowed !== undefined) row.upgradeAllowed = patch.upgradeAllowed;
      return { ...row };
    },
    async remove(id) {
      const index = rows.findIndex((row) => row.id === id);
      if (index === -1) return false;
      rows.splice(index, 1);
      return true;
    },
    async artistExists(artistId) {
      return artists.has(artistId);
    },
    async getArtistQualityProfileId(artistId) {
      return artists.get(artistId) ?? null;
    },
    async setArtistQualityProfileId(artistId, profileId) {
      if (!artists.has(artistId)) return false;
      artists.set(artistId, profileId);
      return true;
    },
  };
}

function profile(id: string, overrides: Partial<MusicQualityProfileRow> = {}): MusicQualityProfileRow {
  return {
    id,
    name: `Profile ${id}`,
    isDefault: false,
    qualities: [{ format: 'mp3' }],
    upgradeAllowed: true,
    createdAt: new Date('2026-12-15T00:00:00Z'),
    ...overrides,
  };
}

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
  expect(caught).toBeInstanceOf(MusicQualityProfileError);
  const profileError = caught as MusicQualityProfileError;
  expect(profileError.status).toBe(status);
  expect(profileError.code).toBe(code);
}

describe('createMusicQualityProfileService', () => {
  it('lists rows as DTOs with ISO timestamps', async () => {
    const service = createMusicQualityProfileService({
      store: createFakeStore([profile('mup-1', { name: 'Lossless' })]),
    });
    expect(await service.list()).toEqual([
      {
        id: 'mup-1',
        name: 'Lossless',
        isDefault: false,
        qualities: [{ format: 'mp3' }],
        upgradeAllowed: true,
        createdAt: '2026-12-15T00:00:00.000Z',
      },
    ]);
  });

  it('creates with the requested qualities and order preserved', async () => {
    const store = createFakeStore();
    const service = createMusicQualityProfileService({ store });
    const qualities: MusicQuality[] = [
      { format: 'flac' },
      { format: 'mp3' },
    ];
    const created = await service.create({ name: 'Hi-Fi', qualities, upgradeAllowed: false });
    expect(created).toMatchObject({ name: 'Hi-Fi', qualities, upgradeAllowed: false, isDefault: false });
    expect(created.createdAt).toBe('2026-12-15T00:00:00.000Z');
  });

  it('rejects duplicate formats with 400 duplicate_quality', async () => {
    const service = createMusicQualityProfileService({ store: createFakeStore() });
    await expectError(
      service.create({
        name: 'Lossless',
        qualities: [{ format: 'flac' }, { format: 'flac' }],
        upgradeAllowed: true,
      }),
      400,
      'duplicate_quality',
    );
  });

  it('rejects an empty allow-list with 400 empty_qualities', async () => {
    const service = createMusicQualityProfileService({ store: createFakeStore() });
    await expectError(
      service.create({ name: 'Lossless', qualities: [], upgradeAllowed: true }),
      400,
      'empty_qualities',
    );
  });

  it('rejects a duplicate name with 409 name_conflict', async () => {
    const service = createMusicQualityProfileService({
      store: createFakeStore([profile('mup-1', { name: 'Lossless' })]),
    });
    await expectError(
      service.create({
        name: 'Lossless',
        qualities: [{ format: 'mp3' }],
        upgradeAllowed: true,
      }),
      409,
      'name_conflict',
    );
  });

  it('updates name, qualities and upgradeAllowed; keeps its own name', async () => {
    const service = createMusicQualityProfileService({
      store: createFakeStore([profile('mup-1', { name: 'Lossless' })]),
    });
    const updated = await service.update('mup-1', {
      name: 'Lossless',
      qualities: [{ format: 'flac' }],
      upgradeAllowed: false,
    });
    expect(updated).toMatchObject({
      id: 'mup-1',
      name: 'Lossless',
      qualities: [{ format: 'flac' }],
      upgradeAllowed: false,
    });
  });

  it('rejects updates for unknown ids, conflicting names and duplicates', async () => {
    const service = createMusicQualityProfileService({
      store: createFakeStore([
        profile('mup-1', { name: 'Lossless' }),
        profile('mup-2', { name: 'Lossy' }),
      ]),
    });
    await expectError(
      service.update('mup-9', {
        name: 'X',
        qualities: [{ format: 'mp3' }],
        upgradeAllowed: true,
      }),
      404,
      'not_found',
    );
    await expectError(
      service.update('mup-1', {
        name: 'Lossy',
        qualities: [{ format: 'mp3' }],
        upgradeAllowed: true,
      }),
      409,
      'name_conflict',
    );
    await expectError(
      service.update('mup-1', {
        name: 'Lossless2',
        qualities: [{ format: 'mp3' }, { format: 'mp3' }],
        upgradeAllowed: true,
      }),
      400,
      'duplicate_quality',
    );
  });

  it('removes non-default profiles and 404s on unknown ids', async () => {
    const service = createMusicQualityProfileService({
      store: createFakeStore([profile('mup-1')]),
    });
    await service.remove('mup-1');
    expect(await service.list()).toHaveLength(0);
    await expectError(service.remove('mup-1'), 404, 'not_found');
  });

  it('protects the default profile from deletion with 409 default_protected', async () => {
    const service = createMusicQualityProfileService({
      store: createFakeStore([profile('mup-1', { name: 'Any', isDefault: true })]),
    });
    await expectError(service.remove('mup-1'), 409, 'default_protected');
    expect(await service.list()).toHaveLength(1);
  });

  it('surfaces corrupt stored qualities as a generic error (500 path)', async () => {
    const service = createMusicQualityProfileService({
      store: createFakeStore([profile('mup-1', { qualities: { bogus: true } })]),
    });
    await expect(service.list()).rejects.toThrow(/invalid stored qualities/);
  });
});

describe('assignArtistProfile', () => {
  it('round-trips an assignment and a null reset', async () => {
    const store = createFakeStore([profile('mup-1')]);
    store.artists.set('artist-1', null);
    const service = createMusicQualityProfileService({ store });

    expect(await service.assignArtistProfile('artist-1', 'mup-1')).toEqual({
      artistId: 'artist-1',
      profileId: 'mup-1',
    });
    expect(store.artists.get('artist-1')).toBe('mup-1');

    expect(await service.assignArtistProfile('artist-1', null)).toEqual({
      artistId: 'artist-1',
      profileId: null,
    });
    expect(store.artists.get('artist-1')).toBeNull();
  });

  it('rejects unknown artists with 404 artist_not_found', async () => {
    const service = createMusicQualityProfileService({
      store: createFakeStore([profile('mup-1')]),
    });
    await expectError(service.assignArtistProfile('artist-9', 'mup-1'), 404, 'artist_not_found');
    await expectError(service.assignArtistProfile('artist-9', null), 404, 'artist_not_found');
  });

  it('rejects an unknown profile with 400 unknown_profile', async () => {
    const store = createFakeStore();
    store.artists.set('artist-1', null);
    const service = createMusicQualityProfileService({ store });
    await expectError(service.assignArtistProfile('artist-1', 'mup-9'), 400, 'unknown_profile');
    expect(store.artists.get('artist-1')).toBeNull();
  });
});

describe('re-grade trigger hook (issue #41)', () => {
  function trackedService(initial: MusicQualityProfileRow[] = []) {
    const store = createFakeStore(initial);
    store.artists.set('artist-1', null);
    const triggerRegrade = vi.fn(async () => 'job-1');
    const service = createMusicQualityProfileService({ store, triggerRegrade });
    return { store, service, triggerRegrade };
  }

  it('fires after a profile update, a removal and an artist assignment', async () => {
    const { service, triggerRegrade } = trackedService([profile('mup-1')]);

    await service.update('mup-1', {
      name: 'Lossless',
      qualities: [{ format: 'flac' }],
      upgradeAllowed: true,
    });
    expect(triggerRegrade).toHaveBeenCalledTimes(1);

    await service.assignArtistProfile('artist-1', 'mup-1');
    expect(triggerRegrade).toHaveBeenCalledTimes(2);

    await service.remove('mup-1');
    expect(triggerRegrade).toHaveBeenCalledTimes(3);
  });

  it('does not fire on create or on failed mutations', async () => {
    const { service, triggerRegrade } = trackedService([profile('mup-1', { name: 'Lossless' })]);

    await service.create({
      name: 'Lossy',
      qualities: [{ format: 'mp3' }],
      upgradeAllowed: true,
    });
    expect(triggerRegrade).not.toHaveBeenCalled();

    await expectError(service.update('mup-9', {
      name: 'X',
      qualities: [{ format: 'mp3' }],
      upgradeAllowed: true,
    }), 404, 'not_found');
    await expectError(service.remove('mup-9'), 404, 'not_found');
    expect(triggerRegrade).not.toHaveBeenCalled();
  });

  it('never fails the mutation when the enqueue itself fails', async () => {
    const store = createFakeStore([profile('mup-1')]);
    const service = createMusicQualityProfileService({
      store,
      triggerRegrade: async () => {
        throw new Error('redis down');
      },
    });

    // The mutation still succeeds; the failed enqueue is best-effort and
    // the manual trigger is the recovery path.
    const updated = await service.update('mup-1', {
      name: 'Lossless',
      qualities: [{ format: 'flac' }],
      upgradeAllowed: true,
    });
    expect(updated.name).toBe('Lossless');
  });
});