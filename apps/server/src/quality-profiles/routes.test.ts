import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
// Aliased so the bare `Response` below stays the global fetch Response —
// the route assertions drive the app over HTTP, not express objects.
import type { NextFunction, Request, Response as ExpressResponse } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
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
import { entityProfileRoutes, qualityProfileRoutes } from './routes.js';
import { createQualityProfileService } from './service.js';
import type { QualityProfileRow, QualityProfileStore } from './store.js';

const servers: Server[] = [];

/**
 * The shared routes (issue #205) are exercised once per module definition,
 * mounted exactly where app.ts mounts them — management at
 * /<module>/quality-profiles, the per-item assignment under /<module> — so
 * the URL normalization (#205) is pinned alongside the behavior.
 */

/** In-memory store stand-in shared by the CRUD and assignment mounts. */
function createFakeStore(moduleId: string, initial: QualityProfileRow[] = []): QualityProfileStore & {
  entities: Map<string, string | null>;
} {
  const rows = [...initial];
  const entities = new Map<string, string | null>();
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
      // uuids like the real store's defaultRandom — the assignment route
      // validates profileId with z.uuid() before the service sees it.
      const created: QualityProfileRow = {
        id: randomUUID(),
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

/** Sample allow-list entries + the invalid-body variants per vocabulary. */
interface RouteFixture<Q> {
  first: Q;
  second: Q;
  /**
   * Wire-level bodies the module's criteria schema must reject with 400
   * invalid_request. Typed as unknown[] on purpose — the values are
   * deliberately outside the criteria vocabulary, so they can't satisfy Q;
   * they only ever travel through JSON.stringify.
   */
  invalidQualities: unknown[];
}

interface RouteTestCase<Q, K extends QualityProfileEntityIdKey> {
  moduleId: string;
  definition: QualityProfileModuleDefinition<Q, K>;
  fixture: RouteFixture<Q>;
  entityIdKey: K;
  entityNotFoundCode: QualityProfileEntityNotFoundCode;
}

const VIDEO_FIXTURE: RouteFixture<TvQuality> = {
  first: { resolution: '1080p', source: 'web' },
  second: { resolution: '720p', source: 'bluray' },
  // Empty list (schema min(1)) and unknown resolution (schema enum) — the
  // third invalid variant (missing upgradeAllowed) is vocabulary-independent.
  invalidQualities: [
    { resolution: '8k', source: 'web' },
  ],
};

const MUSIC_FIXTURE: RouteFixture<MusicQuality> = {
  first: { format: 'flac' },
  second: { format: 'mp3' },
  invalidQualities: [{ format: 'wma' }],
};

const BOOK_FIXTURE: RouteFixture<BookQuality> = {
  first: { format: 'epub' },
  second: { format: 'pdf' },
  invalidQualities: [{ format: 'doc' }],
};

async function expectJson(res: Response, status: number, body: unknown) {
  expect(res.status).toBe(status);
  await expect(res.json()).resolves.toEqual(body);
}

function runRouteSuite<Q, K extends QualityProfileEntityIdKey>(
  label: string,
  testCase: RouteTestCase<Q, K>,
): void {
  const { moduleId, definition, fixture, entityIdKey, entityNotFoundCode } = testCase;

  async function mount(store: QualityProfileStore): Promise<string> {
    const service = createQualityProfileService({ store, definition });
    const app = express();
    app.use(express.json());
    app.use(`/${moduleId}/quality-profiles`, qualityProfileRoutes({ service, definition }));
    app.use(`/${moduleId}`, entityProfileRoutes({ service, definition }));
    app.use((error: Error, _req: Request, res: ExpressResponse, _next: NextFunction) => {
      res.status(500).json({ error: 'internal_error' });
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    servers.push(server);
    return `http://127.0.0.1:${port}`;
  }

  /** The assignment URL for an entity id, built from the module definition. */
  function assignmentUrl(baseUrl: string, entityId: string): string {
    const path = definition.assignmentRoutePath.replace(/:[A-Za-z]+/, entityId);
    return `${baseUrl}/${moduleId}${path}`;
  }

  const MANAGEMENT = `quality-profiles`;

  describe(`quality-profile routes — ${label}`, () => {
    it('lists profiles as DTOs at /<module>/quality-profiles', async () => {
      const url = await mount(
        createFakeStore(moduleId, [
          {
            id: 'qp-1',
            module: moduleId,
            name: 'Any',
            isDefault: true,
            qualities: [fixture.first],
            upgradeAllowed: true,
            createdAt: new Date('2026-12-11T00:00:00Z'),
          },
        ]),
      );
      const res = await fetch(`${url}/${moduleId}/${MANAGEMENT}`);
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual([
        {
          id: 'qp-1',
          name: 'Any',
          isDefault: true,
          qualities: [fixture.first],
          upgradeAllowed: true,
          createdAt: '2026-12-11T00:00:00.000Z',
        },
      ]);
    });

    it('creates with 201 and rejects invalid bodies with 400 invalid_request', async () => {
      const url = await mount(createFakeStore(moduleId));
      const request = {
        name: 'HD',
        qualities: [fixture.first, fixture.second],
        upgradeAllowed: true,
      };
      const res = await fetch(`${url}/${moduleId}/${MANAGEMENT}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { id: string; name: string };
      expect(body.name).toBe('HD');

      for (const invalid of [
        // Empty allow-list (schema min(1))
        { ...request, qualities: [] },
        // Unknown criteria value (schema enum)
        { ...request, qualities: fixture.invalidQualities },
        // Missing upgradeAllowed
        { name: 'X', qualities: [fixture.first] },
      ]) {
        const bad = await fetch(`${url}/${moduleId}/${MANAGEMENT}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(invalid),
        });
        expect(bad.status).toBe(400);
        await expect(bad.json()).resolves.toEqual({ error: 'invalid_request' });
      }
    });

    it('answers 409 name_conflict on duplicate names', async () => {
      const url = await mount(createFakeStore(moduleId));
      const first = await fetch(`${url}/${moduleId}/${MANAGEMENT}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'HD',
          qualities: [fixture.first, fixture.second],
          upgradeAllowed: true,
        }),
      });
      expect(first.status).toBe(201);
      const second = await fetch(`${url}/${moduleId}/${MANAGEMENT}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'HD', qualities: [fixture.first], upgradeAllowed: true }),
      });
      await expectJson(second, 409, { error: 'name_conflict' });
    });

    it('rejects duplicate quality entries with 400 duplicate_quality', async () => {
      const url = await mount(createFakeStore(moduleId));
      const res = await fetch(`${url}/${moduleId}/${MANAGEMENT}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Dupes',
          qualities: [fixture.first, fixture.first],
          upgradeAllowed: true,
        }),
      });
      await expectJson(res, 400, { error: 'duplicate_quality' });
    });

    it('updates with 200 and 404s on unknown ids', async () => {
      const url = await mount(createFakeStore(moduleId));
      const created = await fetch(`${url}/${moduleId}/${MANAGEMENT}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'HD',
          qualities: [fixture.first, fixture.second],
          upgradeAllowed: true,
        }),
      });
      const { id } = (await created.json()) as { id: string };

      const updated = await fetch(`${url}/${moduleId}/${MANAGEMENT}/${id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'HD+',
          qualities: [fixture.first],
          upgradeAllowed: false,
        }),
      });
      expect(updated.status).toBe(200);
      await expect(updated.json()).resolves.toMatchObject({ name: 'HD+', upgradeAllowed: false });

      // A well-formed but unknown uuid — a non-uuid param is rejected with
      // 400 before the service (issue #291, guard test below).
      const missing = await fetch(`${url}/${moduleId}/${MANAGEMENT}/${randomUUID()}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'HD',
          qualities: [fixture.first],
          upgradeAllowed: true,
        }),
      });
      await expectJson(missing, 404, { error: 'not_found' });
    });

    it('deletes with 204, protects the default with 409 and 404s on unknown ids', async () => {
      // Seeded ids are uuids like the real store's defaultRandom: the
      // management routes reject non-uuid params with 400 before the
      // service (issue #291), so the fixtures use well-formed ids.
      const defaultId = randomUUID();
      const store = createFakeStore(moduleId, [
        {
          id: defaultId,
          module: moduleId,
          name: 'Any',
          isDefault: true,
          qualities: [fixture.first],
          upgradeAllowed: true,
          createdAt: new Date('2026-12-11T00:00:00Z'),
        },
      ]);
      const url = await mount(store);

      const protectedRes = await fetch(`${url}/${moduleId}/${MANAGEMENT}/${defaultId}`, {
        method: 'DELETE',
      });
      await expectJson(protectedRes, 409, { error: 'default_protected' });

      const missing = await fetch(`${url}/${moduleId}/${MANAGEMENT}/${randomUUID()}`, {
        method: 'DELETE',
      });
      expect(missing.status).toBe(404);

      const created = await fetch(`${url}/${moduleId}/${MANAGEMENT}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'HD',
          qualities: [fixture.first, fixture.second],
          upgradeAllowed: true,
        }),
      });
      const { id } = (await created.json()) as { id: string };
      const deleted = await fetch(`${url}/${moduleId}/${MANAGEMENT}/${id}`, { method: 'DELETE' });
      expect(deleted.status).toBe(204);
    });

    it('rejects non-uuid profile ids with 400 before the service (issue #291)', async () => {
      const url = await mount(createFakeStore(moduleId));

      const put = await fetch(`${url}/${moduleId}/${MANAGEMENT}/not-a-uuid`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'X', qualities: [fixture.first], upgradeAllowed: true }),
      });
      await expectJson(put, 400, { error: 'invalid_request' });

      const del = await fetch(`${url}/${moduleId}/${MANAGEMENT}/not-a-uuid`, { method: 'DELETE' });
      await expectJson(del, 400, { error: 'invalid_request' });
    });
  });

  describe(`PUT /${moduleId}${definition.assignmentRoutePath}`, () => {
    it('assigns a profile and round-trips through the store', async () => {
      const store = createFakeStore(moduleId);
      const entityId = randomUUID();
      store.entities.set(entityId, null);
      const url = await mount(store);
      const profileRes = await fetch(`${url}/${moduleId}/${MANAGEMENT}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'HD',
          qualities: [fixture.first, fixture.second],
          upgradeAllowed: true,
        }),
      });
      const { id: profileId } = (await profileRes.json()) as { id: string };

      const res = await fetch(assignmentUrl(url, entityId), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profileId }),
      });
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ [entityIdKey]: entityId, profileId });
      expect(store.entities.get(entityId)).toBe(profileId);
    });

    it('resets to the default with profileId null', async () => {
      const store = createFakeStore(moduleId);
      const entityId = randomUUID();
      store.entities.set(entityId, 'qp-1');
      const url = await mount(store);
      const res = await fetch(assignmentUrl(url, entityId), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profileId: null }),
      });
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ [entityIdKey]: entityId, profileId: null });
      expect(store.entities.get(entityId)).toBeNull();
    });

    it(`answers 404 ${entityNotFoundCode} for unknown entities and 400 for unknown profiles`, async () => {
      const store = createFakeStore(moduleId);
      const entityId = randomUUID();
      store.entities.set(entityId, null);
      const url = await mount(store);

      const unknownEntity = await fetch(assignmentUrl(url, randomUUID()), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profileId: null }),
      });
      await expectJson(unknownEntity, 404, { error: entityNotFoundCode });

      const unknownProfile = await fetch(assignmentUrl(url, entityId), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profileId: randomUUID() }),
      });
      await expectJson(unknownProfile, 400, { error: 'unknown_profile' });
    });

    it('rejects malformed entity ids and bodies with 400 invalid_request', async () => {
      // The uuid guard is unified across every module's assignment route
      // (#205) — TV included — so a malformed id never reaches Postgres.
      const store = createFakeStore(moduleId);
      const entityId = randomUUID();
      store.entities.set(entityId, null);
      const url = await mount(store);

      const malformedId = await fetch(assignmentUrl(url, 'not-a-uuid'), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profileId: null }),
      });
      await expectJson(malformedId, 400, { error: 'invalid_request' });

      const malformedBody = await fetch(assignmentUrl(url, entityId), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profileId: 'not-a-uuid' }),
      });
      await expectJson(malformedBody, 400, { error: 'invalid_request' });
    });
  });
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

runRouteSuite('tv', {
  moduleId: 'tv',
  definition: TV_MODULE,
  fixture: VIDEO_FIXTURE,
  entityIdKey: 'seriesId',
  entityNotFoundCode: 'series_not_found',
});

runRouteSuite('movies', {
  moduleId: 'movies',
  definition: MOVIES_MODULE,
  fixture: VIDEO_FIXTURE,
  entityIdKey: 'movieId',
  entityNotFoundCode: 'movie_not_found',
});

runRouteSuite('music', {
  moduleId: 'music',
  definition: MUSIC_MODULE,
  fixture: MUSIC_FIXTURE,
  entityIdKey: 'artistId',
  entityNotFoundCode: 'artist_not_found',
});

runRouteSuite('books', {
  moduleId: 'books',
  definition: BOOKS_MODULE,
  fixture: BOOK_FIXTURE,
  entityIdKey: 'authorId',
  entityNotFoundCode: 'author_not_found',
});