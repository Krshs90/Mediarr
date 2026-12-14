import { describe, expect, it, vi } from 'vitest';
import type { TvQuality } from '@mediarr/shared';
import {
  createMovieQualityProfileService,
  MovieQualityProfileError,
} from './service.js';
import type { MovieQualityProfileRow, MovieQualityProfileStore } from './store.js';

/** In-memory stand-in so profile validation is testable without a live Postgres. */
function createFakeStore(initial: MovieQualityProfileRow[] = []): MovieQualityProfileStore & {
  movies: Map<string, string | null>;
} {
  const rows = [...initial];
  const movies = new Map<string, string | null>();
  let nextId = 1;
  return {
    movies,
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
      const created: MovieQualityProfileRow = {
        id: `mqp-${nextId++}`,
        name: row.name,
        isDefault: row.isDefault ?? false,
        qualities: row.qualities,
        upgradeAllowed: row.upgradeAllowed,
        createdAt: new Date('2026-12-13T00:00:00Z'),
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
    async movieExists(movieId) {
      return movies.has(movieId);
    },
    async getMovieQualityProfileId(movieId) {
      return movies.get(movieId) ?? null;
    },
    async setMovieQualityProfileId(movieId, profileId) {
      if (!movies.has(movieId)) return false;
      movies.set(movieId, profileId);
      return true;
    },
  };
}

function profile(id: string, overrides: Partial<MovieQualityProfileRow> = {}): MovieQualityProfileRow {
  return {
    id,
    name: `Profile ${id}`,
    isDefault: false,
    qualities: [{ resolution: '1080p', source: 'web' }],
    upgradeAllowed: true,
    createdAt: new Date('2026-12-13T00:00:00Z'),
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
  expect(caught).toBeInstanceOf(MovieQualityProfileError);
  const profileError = caught as MovieQualityProfileError;
  expect(profileError.status).toBe(status);
  expect(profileError.code).toBe(code);
}

describe('createMovieQualityProfileService', () => {
  it('lists rows as DTOs with ISO timestamps', async () => {
    const service = createMovieQualityProfileService({
      store: createFakeStore([profile('mqp-1', { name: 'HD' })]),
    });
    expect(await service.list()).toEqual([
      {
        id: 'mqp-1',
        name: 'HD',
        isDefault: false,
        qualities: [{ resolution: '1080p', source: 'web' }],
        upgradeAllowed: true,
        createdAt: '2026-12-13T00:00:00.000Z',
      },
    ]);
  });

  it('creates with the requested qualities and order preserved', async () => {
    const store = createFakeStore();
    const service = createMovieQualityProfileService({ store });
    const qualities: TvQuality[] = [
      { resolution: '2160p', source: 'bluray' },
      { resolution: '1080p', source: 'web' },
    ];
    const created = await service.create({ name: '4K', qualities, upgradeAllowed: false });
    expect(created).toMatchObject({ name: '4K', qualities, upgradeAllowed: false, isDefault: false });
    expect(created.createdAt).toBe('2026-12-13T00:00:00.000Z');
  });

  it('rejects duplicate resolution/source pairs with 400 duplicate_quality', async () => {
    const service = createMovieQualityProfileService({ store: createFakeStore() });
    await expectError(
      service.create({
        name: 'HD',
        qualities: [
          { resolution: '1080p', source: 'web' },
          { resolution: '1080p', source: 'web' },
        ],
        upgradeAllowed: true,
      }),
      400,
      'duplicate_quality',
    );
  });

  it('rejects an empty allow-list with 400 empty_qualities', async () => {
    const service = createMovieQualityProfileService({ store: createFakeStore() });
    await expectError(
      service.create({ name: 'HD', qualities: [], upgradeAllowed: true }),
      400,
      'empty_qualities',
    );
  });

  it('rejects a duplicate name with 409 name_conflict', async () => {
    const service = createMovieQualityProfileService({
      store: createFakeStore([profile('mqp-1', { name: 'HD' })]),
    });
    await expectError(
      service.create({
        name: 'HD',
        qualities: [{ resolution: '720p', source: 'web' }],
        upgradeAllowed: true,
      }),
      409,
      'name_conflict',
    );
  });

  it('updates name, qualities and upgradeAllowed; keeps its own name', async () => {
    const service = createMovieQualityProfileService({
      store: createFakeStore([profile('mqp-1', { name: 'HD' })]),
    });
    const updated = await service.update('mqp-1', {
      name: 'HD',
      qualities: [{ resolution: '2160p', source: 'bluray' }],
      upgradeAllowed: false,
    });
    expect(updated).toMatchObject({
      id: 'mqp-1',
      name: 'HD',
      qualities: [{ resolution: '2160p', source: 'bluray' }],
      upgradeAllowed: false,
    });
  });

  it('rejects updates for unknown ids, conflicting names and duplicates', async () => {
    const service = createMovieQualityProfileService({
      store: createFakeStore([
        profile('mqp-1', { name: 'HD' }),
        profile('mqp-2', { name: 'SD' }),
      ]),
    });
    await expectError(
      service.update('mqp-9', {
        name: 'X',
        qualities: [{ resolution: '720p', source: 'web' }],
        upgradeAllowed: true,
      }),
      404,
      'not_found',
    );
    await expectError(
      service.update('mqp-1', {
        name: 'SD',
        qualities: [{ resolution: '720p', source: 'web' }],
        upgradeAllowed: true,
      }),
      409,
      'name_conflict',
    );
    await expectError(
      service.update('mqp-1', {
        name: 'HD2',
        qualities: [
          { resolution: '720p', source: 'web' },
          { resolution: '720p', source: 'web' },
        ],
        upgradeAllowed: true,
      }),
      400,
      'duplicate_quality',
    );
  });

  it('removes non-default profiles and 404s on unknown ids', async () => {
    const service = createMovieQualityProfileService({
      store: createFakeStore([profile('mqp-1')]),
    });
    await service.remove('mqp-1');
    expect(await service.list()).toHaveLength(0);
    await expectError(service.remove('mqp-1'), 404, 'not_found');
  });

  it('protects the default profile from deletion with 409 default_protected', async () => {
    const service = createMovieQualityProfileService({
      store: createFakeStore([profile('mqp-1', { name: 'Any', isDefault: true })]),
    });
    await expectError(service.remove('mqp-1'), 409, 'default_protected');
    expect(await service.list()).toHaveLength(1);
  });

  it('surfaces corrupt stored qualities as a generic error (500 path)', async () => {
    const service = createMovieQualityProfileService({
      store: createFakeStore([profile('mqp-1', { qualities: { bogus: true } })]),
    });
    await expect(service.list()).rejects.toThrow(/invalid stored qualities/);
  });
});

describe('assignMovieProfile', () => {
  it('round-trips an assignment and a null reset', async () => {
    const store = createFakeStore([profile('mqp-1')]);
    store.movies.set('movie-1', null);
    const service = createMovieQualityProfileService({ store });

    expect(await service.assignMovieProfile('movie-1', 'mqp-1')).toEqual({
      movieId: 'movie-1',
      profileId: 'mqp-1',
    });
    expect(store.movies.get('movie-1')).toBe('mqp-1');

    expect(await service.assignMovieProfile('movie-1', null)).toEqual({
      movieId: 'movie-1',
      profileId: null,
    });
    expect(store.movies.get('movie-1')).toBeNull();
  });

  it('rejects unknown movies with 404 movie_not_found', async () => {
    const service = createMovieQualityProfileService({
      store: createFakeStore([profile('mqp-1')]),
    });
    await expectError(service.assignMovieProfile('movie-9', 'mqp-1'), 404, 'movie_not_found');
    await expectError(service.assignMovieProfile('movie-9', null), 404, 'movie_not_found');
  });

  it('rejects an unknown profile with 400 unknown_profile', async () => {
    const store = createFakeStore();
    store.movies.set('movie-1', null);
    const service = createMovieQualityProfileService({ store });
    await expectError(service.assignMovieProfile('movie-1', 'mqp-9'), 400, 'unknown_profile');
    expect(store.movies.get('movie-1')).toBeNull();
  });
});

describe('re-grade trigger hook (issue #37)', () => {
  function trackedService(initial: MovieQualityProfileRow[] = []) {
    const store = createFakeStore(initial);
    store.movies.set('movie-1', null);
    const triggerRegrade = vi.fn(async () => 'job-1');
    const service = createMovieQualityProfileService({ store, triggerRegrade });
    return { store, service, triggerRegrade };
  }

  it('fires after a profile update, a removal and a movie assignment', async () => {
    const { service, triggerRegrade } = trackedService([profile('mqp-1')]);

    await service.update('mqp-1', {
      name: 'HD',
      qualities: [{ resolution: '720p', source: 'web' }],
      upgradeAllowed: true,
    });
    expect(triggerRegrade).toHaveBeenCalledTimes(1);

    await service.assignMovieProfile('movie-1', 'mqp-1');
    expect(triggerRegrade).toHaveBeenCalledTimes(2);

    await service.remove('mqp-1');
    expect(triggerRegrade).toHaveBeenCalledTimes(3);
  });

  it('does not fire on create or on failed mutations', async () => {
    const { service, triggerRegrade } = trackedService([profile('mqp-1', { name: 'HD' })]);

    await service.create({
      name: 'SD',
      qualities: [{ resolution: '480p', source: 'dvd' }],
      upgradeAllowed: true,
    });
    expect(triggerRegrade).not.toHaveBeenCalled();

    await expectError(service.update('mqp-9', {
      name: 'X',
      qualities: [{ resolution: '720p', source: 'web' }],
      upgradeAllowed: true,
    }), 404, 'not_found');
    await expectError(service.remove('mqp-9'), 404, 'not_found');
    expect(triggerRegrade).not.toHaveBeenCalled();
  });

  it('never fails the mutation when the enqueue itself fails', async () => {
    const store = createFakeStore([profile('mqp-1')]);
    const service = createMovieQualityProfileService({
      store,
      triggerRegrade: async () => {
        throw new Error('redis down');
      },
    });

    // The mutation still succeeds; the failed enqueue is best-effort and
    // the manual trigger is the recovery path.
    const updated = await service.update('mqp-1', {
      name: 'HD',
      qualities: [{ resolution: '720p', source: 'web' }],
      upgradeAllowed: true,
    });
    expect(updated.name).toBe('HD');
  });
});