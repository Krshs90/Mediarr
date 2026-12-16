import { describe, expect, it, vi } from 'vitest';
import type { BookQuality } from '@mediarr/shared';
import {
  createBookQualityProfileService,
  BookQualityProfileError,
} from './service.js';
import type { BookQualityProfileRow, BookQualityProfileStore } from './store.js';

/** In-memory stand-in so profile validation is testable without a live Postgres. */
function createFakeStore(initial: BookQualityProfileRow[] = []): BookQualityProfileStore & {
  authors: Map<string, string | null>;
} {
  const rows = [...initial];
  const authors = new Map<string, string | null>();
  let nextId = 1;
  return {
    authors,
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
      const created: BookQualityProfileRow = {
        id: `bup-${nextId++}`,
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
    async authorExists(authorId) {
      return authors.has(authorId);
    },
    async getAuthorQualityProfileId(authorId) {
      return authors.get(authorId) ?? null;
    },
    async setAuthorQualityProfileId(authorId, profileId) {
      if (!authors.has(authorId)) return false;
      authors.set(authorId, profileId);
      return true;
    },
  };
}

function profile(id: string, overrides: Partial<BookQualityProfileRow> = {}): BookQualityProfileRow {
  return {
    id,
    name: `Profile ${id}`,
    isDefault: false,
    qualities: [{ format: 'epub' }],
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
  expect(caught).toBeInstanceOf(BookQualityProfileError);
  const profileError = caught as BookQualityProfileError;
  expect(profileError.status).toBe(status);
  expect(profileError.code).toBe(code);
}

describe('createBookQualityProfileService', () => {
  it('lists rows as DTOs with ISO timestamps', async () => {
    const service = createBookQualityProfileService({
      store: createFakeStore([profile('bup-1', { name: 'Reflowable' })]),
    });
    expect(await service.list()).toEqual([
      {
        id: 'bup-1',
        name: 'Reflowable',
        isDefault: false,
        qualities: [{ format: 'epub' }],
        upgradeAllowed: true,
        createdAt: '2026-12-15T00:00:00.000Z',
      },
    ]);
  });

  it('creates with the requested qualities and order preserved', async () => {
    const store = createFakeStore();
    const service = createBookQualityProfileService({ store });
    const qualities: BookQuality[] = [
      { format: 'epub' },
      { format: 'pdf' },
    ];
    const created = await service.create({ name: 'Hi-Fi', qualities, upgradeAllowed: false });
    expect(created).toMatchObject({ name: 'Hi-Fi', qualities, upgradeAllowed: false, isDefault: false });
    expect(created.createdAt).toBe('2026-12-15T00:00:00.000Z');
  });

  it('rejects duplicate formats with 400 duplicate_quality', async () => {
    const service = createBookQualityProfileService({ store: createFakeStore() });
    await expectError(
      service.create({
        name: 'Reflowable',
        qualities: [{ format: 'epub' }, { format: 'epub' }],
        upgradeAllowed: true,
      }),
      400,
      'duplicate_quality',
    );
  });

  it('rejects an empty allow-list with 400 empty_qualities', async () => {
    const service = createBookQualityProfileService({ store: createFakeStore() });
    await expectError(
      service.create({ name: 'Reflowable', qualities: [], upgradeAllowed: true }),
      400,
      'empty_qualities',
    );
  });

  it('rejects a duplicate name with 409 name_conflict', async () => {
    const service = createBookQualityProfileService({
      store: createFakeStore([profile('bup-1', { name: 'Reflowable' })]),
    });
    await expectError(
      service.create({
        name: 'Reflowable',
        qualities: [{ format: 'epub' }],
        upgradeAllowed: true,
      }),
      409,
      'name_conflict',
    );
  });

  it('updates name, qualities and upgradeAllowed; keeps its own name', async () => {
    const service = createBookQualityProfileService({
      store: createFakeStore([profile('bup-1', { name: 'Reflowable' })]),
    });
    const updated = await service.update('bup-1', {
      name: 'Reflowable',
      qualities: [{ format: 'pdf' }],
      upgradeAllowed: false,
    });
    expect(updated).toMatchObject({
      id: 'bup-1',
      name: 'Reflowable',
      qualities: [{ format: 'pdf' }],
      upgradeAllowed: false,
    });
  });

  it('rejects updates for unknown ids, conflicting names and duplicates', async () => {
    const service = createBookQualityProfileService({
      store: createFakeStore([
        profile('bup-1', { name: 'Reflowable' }),
        profile('bup-2', { name: 'Kindle' }),
      ]),
    });
    await expectError(
      service.update('bup-9', {
        name: 'X',
        qualities: [{ format: 'epub' }],
        upgradeAllowed: true,
      }),
      404,
      'not_found',
    );
    await expectError(
      service.update('bup-1', {
        name: 'Kindle',
        qualities: [{ format: 'epub' }],
        upgradeAllowed: true,
      }),
      409,
      'name_conflict',
    );
    await expectError(
      service.update('bup-1', {
        name: 'Reflowable2',
        qualities: [{ format: 'epub' }, { format: 'epub' }],
        upgradeAllowed: true,
      }),
      400,
      'duplicate_quality',
    );
  });

  it('removes non-default profiles and 404s on unknown ids', async () => {
    const service = createBookQualityProfileService({
      store: createFakeStore([profile('bup-1')]),
    });
    await service.remove('bup-1');
    expect(await service.list()).toHaveLength(0);
    await expectError(service.remove('bup-1'), 404, 'not_found');
  });

  it('protects the default profile from deletion with 409 default_protected', async () => {
    const service = createBookQualityProfileService({
      store: createFakeStore([profile('bup-1', { name: 'Any', isDefault: true })]),
    });
    await expectError(service.remove('bup-1'), 409, 'default_protected');
    expect(await service.list()).toHaveLength(1);
  });

  it('surfaces corrupt stored qualities as a generic error (500 path)', async () => {
    const service = createBookQualityProfileService({
      store: createFakeStore([profile('bup-1', { qualities: { bogus: true } })]),
    });
    await expect(service.list()).rejects.toThrow(/invalid stored qualities/);
  });
});

describe('assignAuthorProfile', () => {
  it('round-trips an assignment and a null reset', async () => {
    const store = createFakeStore([profile('bup-1')]);
    store.authors.set('author-1', null);
    const service = createBookQualityProfileService({ store });

    expect(await service.assignAuthorProfile('author-1', 'bup-1')).toEqual({
      authorId: 'author-1',
      profileId: 'bup-1',
    });
    expect(store.authors.get('author-1')).toBe('bup-1');

    expect(await service.assignAuthorProfile('author-1', null)).toEqual({
      authorId: 'author-1',
      profileId: null,
    });
    expect(store.authors.get('author-1')).toBeNull();
  });

  it('rejects unknown authors with 404 author_not_found', async () => {
    const service = createBookQualityProfileService({
      store: createFakeStore([profile('bup-1')]),
    });
    await expectError(service.assignAuthorProfile('author-9', 'bup-1'), 404, 'author_not_found');
    await expectError(service.assignAuthorProfile('author-9', null), 404, 'author_not_found');
  });

  it('rejects an unknown profile with 400 unknown_profile', async () => {
    const store = createFakeStore();
    store.authors.set('author-1', null);
    const service = createBookQualityProfileService({ store });
    await expectError(service.assignAuthorProfile('author-1', 'bup-9'), 400, 'unknown_profile');
    expect(store.authors.get('author-1')).toBeNull();
  });
});

describe('re-grade trigger hook (issue #45)', () => {
  function trackedService(initial: BookQualityProfileRow[] = []) {
    const store = createFakeStore(initial);
    store.authors.set('author-1', null);
    const triggerRegrade = vi.fn(async () => 'job-1');
    const service = createBookQualityProfileService({ store, triggerRegrade });
    return { store, service, triggerRegrade };
  }

  it('fires after a profile update, a removal and an author assignment', async () => {
    const { service, triggerRegrade } = trackedService([profile('bup-1')]);

    await service.update('bup-1', {
      name: 'Reflowable',
      qualities: [{ format: 'epub' }],
      upgradeAllowed: true,
    });
    expect(triggerRegrade).toHaveBeenCalledTimes(1);

    await service.assignAuthorProfile('author-1', 'bup-1');
    expect(triggerRegrade).toHaveBeenCalledTimes(2);

    await service.remove('bup-1');
    expect(triggerRegrade).toHaveBeenCalledTimes(3);
  });

  it('does not fire on create or on failed mutations', async () => {
    const { service, triggerRegrade } = trackedService([profile('bup-1', { name: 'Reflowable' })]);

    await service.create({
      name: 'Kindle',
      qualities: [{ format: 'azw3' }],
      upgradeAllowed: true,
    });
    expect(triggerRegrade).not.toHaveBeenCalled();

    await expectError(service.update('bup-9', {
      name: 'X',
      qualities: [{ format: 'epub' }],
      upgradeAllowed: true,
    }), 404, 'not_found');
    await expectError(service.remove('bup-9'), 404, 'not_found');
    expect(triggerRegrade).not.toHaveBeenCalled();
  });

  it('never fails the mutation when the enqueue itself fails', async () => {
    const store = createFakeStore([profile('bup-1')]);
    const service = createBookQualityProfileService({
      store,
      triggerRegrade: async () => {
        throw new Error('redis down');
      },
    });

    // The mutation still succeeds; the failed enqueue is best-effort and
    // the manual trigger is the recovery path.
    const updated = await service.update('bup-1', {
      name: 'Reflowable',
      qualities: [{ format: 'epub' }],
      upgradeAllowed: true,
    });
    expect(updated.name).toBe('Reflowable');
  });
});
