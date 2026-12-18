import { describe, expect, it, vi } from 'vitest';
import type { BookQuality, MusicQuality, TvQuality } from '@mediarr/shared';
import {
  BOOKS_MODULE,
  MUSIC_MODULE,
  MOVIES_MODULE,
  TV_MODULE,
  type QualityProfileEntityIdKey,
  type QualityProfileEntityNotFoundCode,
  type QualityProfileModuleDefinition,
} from './modules.js';
import {
  createQualityProfileService,
  QualityProfileError,
} from './service.js';
import type { QualityProfileRow, QualityProfileStore } from './store.js';

/**
 * The shared service (issue #205) is exercised once per module definition —
 * the four parallel suites it replaced (#109/#37/#41/#45) differed only in
 * the criteria vocabulary, the duplicate key, the entity codes and the
 * assignment response key, so every case below runs against all four via
 * runServiceSuite.
 */

/** In-memory stand-in so profile validation is testable without a live Postgres. */
function createFakeStore(moduleId: string, initial: QualityProfileRow[] = []): QualityProfileStore & {
  entities: Map<string, string | null>;
} {
  const rows = [...initial];
  const entities = new Map<string, string | null>();
  let nextId = 1;
  return {
    entities,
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
      const created: QualityProfileRow = {
        id: `qp-${nextId++}`,
        module: moduleId,
        name: row.name,
        isDefault: row.isDefault ?? false,
        qualities: row.qualities,
        upgradeAllowed: row.upgradeAllowed,
        createdAt: new Date('2026-12-11T00:00:00Z'),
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
    async entityExists(entityId) {
      return entities.has(entityId);
    },
    async getEntityQualityProfileId(entityId) {
      return entities.get(entityId) ?? null;
    },
    async setEntityQualityProfileId(entityId, profileId) {
      if (!entities.has(entityId)) return false;
      entities.set(entityId, profileId);
      return true;
    },
  };
}

/** Sample allow-list entries per module vocabulary; duplicates key off the module's key. */
interface QualityFixture<Q> {
  first: Q;
  second: Q;
  duplicatePair: [Q, Q];
  corrupt: unknown;
}

interface ServiceTestCase<Q, K extends QualityProfileEntityIdKey> {
  moduleId: string;
  definition: QualityProfileModuleDefinition<Q, K>;
  qualities: QualityFixture<Q>;
  entityIdKey: K;
  entityNotFoundCode: QualityProfileEntityNotFoundCode;
}

const VIDEO_QUALITIES: QualityFixture<TvQuality> = {
  first: { resolution: '1080p', source: 'web' },
  second: { resolution: '720p', source: 'web' },
  duplicatePair: [
    { resolution: '1080p', source: 'web' },
    { resolution: '1080p', source: 'web' },
  ],
  corrupt: { bogus: true },
};

const MUSIC_QUALITIES: QualityFixture<MusicQuality> = {
  first: { format: 'flac' },
  second: { format: 'mp3' },
  duplicatePair: [
    { format: 'flac' },
    { format: 'flac' },
  ],
  corrupt: { bogus: true },
};

const BOOK_QUALITIES: QualityFixture<BookQuality> = {
  first: { format: 'epub' },
  second: { format: 'pdf' },
  duplicatePair: [
    { format: 'epub' },
    { format: 'epub' },
  ],
  corrupt: { bogus: true },
};

function profile(
  id: string,
  moduleId: string,
  qualities: unknown,
  overrides: Partial<QualityProfileRow> = {},
): QualityProfileRow {
  return {
    id,
    module: moduleId,
    name: `Profile ${id}`,
    isDefault: false,
    qualities,
    upgradeAllowed: true,
    createdAt: new Date('2026-12-11T00:00:00Z'),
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
  expect(caught).toBeInstanceOf(QualityProfileError);
  const profileError = caught as QualityProfileError;
  expect(profileError.status).toBe(status);
  expect(profileError.code).toBe(code);
}

function runServiceSuite<Q, K extends QualityProfileEntityIdKey>(
  label: string,
  testCase: ServiceTestCase<Q, K>,
): void {
  const { moduleId, definition, qualities, entityIdKey, entityNotFoundCode } = testCase;

  function createService(store: QualityProfileStore, triggerRegrade?: () => Promise<unknown>) {
    return createQualityProfileService({ store, definition, triggerRegrade });
  }

  describe(`quality-profile service — ${label}`, () => {
    it('lists rows as DTOs with ISO timestamps', async () => {
      const store = createFakeStore(moduleId, [
        profile('qp-1', moduleId, [qualities.first], { name: 'HD' }),
      ]);
      const service = createService(store);
      expect(await service.list()).toEqual([
        {
          id: 'qp-1',
          name: 'HD',
          isDefault: false,
          qualities: [qualities.first],
          upgradeAllowed: true,
          createdAt: '2026-12-11T00:00:00.000Z',
        },
      ]);
    });

    it('creates with the requested qualities and order preserved', async () => {
      const store = createFakeStore(moduleId);
      const service = createService(store);
      const requested = [qualities.first, qualities.second];
      const created = await service.create({
        name: 'HD',
        qualities: requested,
        upgradeAllowed: false,
      });
      expect(created).toMatchObject({
        name: 'HD',
        qualities: requested,
        upgradeAllowed: false,
        isDefault: false,
      });
      expect(created.createdAt).toBe('2026-12-11T00:00:00.000Z');
    });

    it('rejects duplicate entries with 400 duplicate_quality', async () => {
      const service = createService(createFakeStore(moduleId));
      await expectError(
        service.create({
          name: 'HD',
          qualities: [...qualities.duplicatePair],
          upgradeAllowed: true,
        }),
        400,
        'duplicate_quality',
      );
    });

    it('rejects an empty allow-list with 400 empty_qualities', async () => {
      const service = createService(createFakeStore(moduleId));
      await expectError(
        service.create({ name: 'HD', qualities: [], upgradeAllowed: true }),
        400,
        'empty_qualities',
      );
    });

    it('rejects a duplicate name with 409 name_conflict', async () => {
      const store = createFakeStore(moduleId, [
        profile('qp-1', moduleId, [qualities.first], { name: 'HD' }),
      ]);
      const service = createService(store);
      await expectError(
        service.create({
          name: 'HD',
          qualities: [qualities.second],
          upgradeAllowed: true,
        }),
        409,
        'name_conflict',
      );
    });

    it('updates name, qualities and upgradeAllowed; keeps its own name', async () => {
      const store = createFakeStore(moduleId, [
        profile('qp-1', moduleId, [qualities.first], { name: 'HD' }),
      ]);
      const service = createService(store);
      const updated = await service.update('qp-1', {
        name: 'HD',
        qualities: [qualities.second],
        upgradeAllowed: false,
      });
      expect(updated).toMatchObject({
        id: 'qp-1',
        name: 'HD',
        qualities: [qualities.second],
        upgradeAllowed: false,
      });
    });

    it('rejects updates for unknown ids, conflicting names and duplicates', async () => {
      const store = createFakeStore(moduleId, [
        profile('qp-1', moduleId, [qualities.first], { name: 'HD' }),
        profile('qp-2', moduleId, [qualities.second], { name: 'SD' }),
      ]);
      const service = createService(store);
      await expectError(
        service.update('qp-9', {
          name: 'X',
          qualities: [qualities.second],
          upgradeAllowed: true,
        }),
        404,
        'not_found',
      );
      await expectError(
        service.update('qp-1', {
          name: 'SD',
          qualities: [qualities.second],
          upgradeAllowed: true,
        }),
        409,
        'name_conflict',
      );
      await expectError(
        service.update('qp-1', {
          name: 'HD2',
          qualities: [...qualities.duplicatePair],
          upgradeAllowed: true,
        }),
        400,
        'duplicate_quality',
      );
    });

    it('removes non-default profiles and 404s on unknown ids', async () => {
      const store = createFakeStore(moduleId, [profile('qp-1', moduleId, [qualities.first])]);
      const service = createService(store);
      await service.remove('qp-1');
      expect(await service.list()).toHaveLength(0);
      await expectError(service.remove('qp-1'), 404, 'not_found');
    });

    it('protects the default profile from deletion with 409 default_protected', async () => {
      const store = createFakeStore(moduleId, [
        profile('qp-1', moduleId, [qualities.first], { name: 'Any', isDefault: true }),
      ]);
      const service = createService(store);
      await expectError(service.remove('qp-1'), 409, 'default_protected');
      expect(await service.list()).toHaveLength(1);
    });

    it('surfaces corrupt stored qualities as a generic error (500 path)', async () => {
      const store = createFakeStore(moduleId, [profile('qp-1', moduleId, qualities.corrupt)]);
      const service = createService(store);
      await expect(service.list()).rejects.toThrow(/invalid stored qualities/);
    });

    describe('assignEntityProfile', () => {
      it('round-trips an assignment and a null reset, echoing the entity key', async () => {
        const store = createFakeStore(moduleId, [profile('qp-1', moduleId, [qualities.first])]);
        store.entities.set('entity-1', null);
        const service = createService(store);

        expect(await service.assignEntityProfile('entity-1', 'qp-1')).toEqual({
          [entityIdKey]: 'entity-1',
          profileId: 'qp-1',
        });
        expect(store.entities.get('entity-1')).toBe('qp-1');

        expect(await service.assignEntityProfile('entity-1', null)).toEqual({
          [entityIdKey]: 'entity-1',
          profileId: null,
        });
        expect(store.entities.get('entity-1')).toBeNull();
      });

      it(`rejects an unknown entity with 404 ${entityNotFoundCode}`, async () => {
        const store = createFakeStore(moduleId, [profile('qp-1', moduleId, [qualities.first])]);
        const service = createService(store);
        await expectError(
          service.assignEntityProfile('entity-9', 'qp-1'),
          404,
          entityNotFoundCode,
        );
        await expectError(
          service.assignEntityProfile('entity-9', null),
          404,
          entityNotFoundCode,
        );
      });

      it('rejects an unknown profile with 400 unknown_profile', async () => {
        const store = createFakeStore(moduleId);
        store.entities.set('entity-1', null);
        const service = createService(store);
        await expectError(service.assignEntityProfile('entity-1', 'qp-9'), 400, 'unknown_profile');
        expect(store.entities.get('entity-1')).toBeNull();
      });
    });

    describe('re-grade trigger hook', () => {
      function trackedService() {
        const store = createFakeStore(moduleId, [profile('qp-1', moduleId, [qualities.first])]);
        store.entities.set('entity-1', null);
        const triggerRegrade = vi.fn(async () => 'job-1');
        const service = createService(store, triggerRegrade);
        return { store, service, triggerRegrade };
      }

      it('fires after a profile update, a removal and an entity assignment', async () => {
        const { service, triggerRegrade } = trackedService();

        await service.update('qp-1', {
          name: 'HD',
          qualities: [qualities.second],
          upgradeAllowed: true,
        });
        expect(triggerRegrade).toHaveBeenCalledTimes(1);

        await service.assignEntityProfile('entity-1', 'qp-1');
        expect(triggerRegrade).toHaveBeenCalledTimes(2);

        await service.remove('qp-1');
        expect(triggerRegrade).toHaveBeenCalledTimes(3);
      });

      it('does not fire on create or on failed mutations', async () => {
        const { service, triggerRegrade } = trackedService();

        await service.create({
          name: 'SD',
          qualities: [qualities.second],
          upgradeAllowed: true,
        });
        expect(triggerRegrade).not.toHaveBeenCalled();

        await expectError(
          service.update('qp-9', {
            name: 'X',
            qualities: [qualities.second],
            upgradeAllowed: true,
          }),
          404,
          'not_found',
        );
        await expectError(service.remove('qp-9'), 404, 'not_found');
        expect(triggerRegrade).not.toHaveBeenCalled();
      });

      it('never fails the mutation when the enqueue itself fails', async () => {
        const store = createFakeStore(moduleId, [profile('qp-1', moduleId, [qualities.first])]);
        const service = createQualityProfileService({
          store,
          definition,
          triggerRegrade: async () => {
            throw new Error('redis down');
          },
        });

        // The mutation still succeeds; the failed enqueue is best-effort and
        // the manual trigger is the recovery path.
        const updated = await service.update('qp-1', {
          name: 'HD',
          qualities: [qualities.second],
          upgradeAllowed: true,
        });
        expect(updated.name).toBe('HD');
      });
    });
  });
}

runServiceSuite('tv', {
  moduleId: 'tv',
  definition: TV_MODULE,
  qualities: VIDEO_QUALITIES,
  entityIdKey: 'seriesId',
  entityNotFoundCode: 'series_not_found',
});

runServiceSuite('movies', {
  moduleId: 'movies',
  definition: MOVIES_MODULE,
  qualities: VIDEO_QUALITIES,
  entityIdKey: 'movieId',
  entityNotFoundCode: 'movie_not_found',
});

runServiceSuite('music', {
  moduleId: 'music',
  definition: MUSIC_MODULE,
  qualities: MUSIC_QUALITIES,
  entityIdKey: 'artistId',
  entityNotFoundCode: 'artist_not_found',
});

runServiceSuite('books', {
  moduleId: 'books',
  definition: BOOKS_MODULE,
  qualities: BOOK_QUALITIES,
  entityIdKey: 'authorId',
  entityNotFoundCode: 'author_not_found',
});