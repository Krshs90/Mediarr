import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createBookQualityProfileService } from './service.js';
import { bookProfileRoutes } from './routes.js';
import type { BookQualityProfileRow, BookQualityProfileStore } from './store.js';

const servers: Server[] = [];

/**
 * Pins the author→profile assignment route (#45) at its exact URL shape:
 * PUT /books/:authorId/quality-profile — no extra `/authors/` segment. The
 * web client (issue #46) calls this path; a segment mismatch once answered
 * 404 through the app-level catch-all, and only a route-level test sees it
 * (the music route's pin, #41).
 */
const AUTHOR_ID = randomUUID();
const PROFILE_ID = randomUUID();

function createFakeStore(): BookQualityProfileStore & {
  authors: Set<string>;
  assignments: Map<string, string | null>;
} {
  const profiles: BookQualityProfileRow[] = [
    {
      id: PROFILE_ID,
      name: 'Any',
      isDefault: true,
      qualities: [{ format: 'epub' }],
      upgradeAllowed: true,
      createdAt: new Date('2026-12-15T00:00:00.000Z'),
    },
  ];
  const authors = new Set<string>([AUTHOR_ID]);
  const assignments = new Map<string, string | null>();
  return {
    authors,
    assignments,
    async list() {
      return [...profiles];
    },
    async getById(id) {
      return profiles.find((profile) => profile.id === id) ?? null;
    },
    async getByName(name) {
      return profiles.find((profile) => profile.name === name) ?? null;
    },
    async getDefault() {
      return profiles.find((profile) => profile.isDefault) ?? null;
    },
    async insert() {
      throw new Error('insert is not part of the assignment route');
    },
    async update() {
      throw new Error('update is not part of the assignment route');
    },
    async remove() {
      throw new Error('remove is not part of the assignment route');
    },
    async authorExists(authorId) {
      return authors.has(authorId);
    },
    async getAuthorQualityProfileId(authorId) {
      return assignments.get(authorId) ?? null;
    },
    async setAuthorQualityProfileId(authorId, profileId) {
      if (!authors.has(authorId)) return false;
      assignments.set(authorId, profileId);
      return true;
    },
  };
}

async function mount(store: ReturnType<typeof createFakeStore>): Promise<{
  url: string;
  triggerRegrade: ReturnType<typeof vi.fn>;
}> {
  const triggerRegrade = vi.fn(async () => undefined);
  const service = createBookQualityProfileService({ store, triggerRegrade });
  const app = express();
  app.use(express.json());
  // Mirrors the app.ts mount: the assignment router owns /:authorId/...
  // directly under /api/v1/books.
  app.use('/books', bookProfileRoutes({ service }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return { url: `http://127.0.0.1:${port}`, triggerRegrade };
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

// Deliberately un-annotated: the express `Response` imported above shadows
// the global fetch response type, so inference keeps the two apart.
function put(url: string, body: unknown) {
  return fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('PUT /books/:authorId/quality-profile', () => {
  it('assigns a profile at the URL the web client calls', async () => {
    const store = createFakeStore();
    const { url, triggerRegrade } = await mount(store);

    const res = await put(`${url}/books/${AUTHOR_ID}/quality-profile`, { profileId: PROFILE_ID });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ authorId: AUTHOR_ID, profileId: PROFILE_ID });
    expect(store.assignments.get(AUTHOR_ID)).toBe(PROFILE_ID);
    // The effective profile changed; the re-grade sweep is enqueued.
    expect(triggerRegrade).toHaveBeenCalledOnce();
  });

  it('resets to the default profile with a null profileId', async () => {
    const store = createFakeStore();
    store.assignments.set(AUTHOR_ID, PROFILE_ID);
    const { url } = await mount(store);

    const res = await put(`${url}/books/${AUTHOR_ID}/quality-profile`, { profileId: null });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ authorId: AUTHOR_ID, profileId: null });
    expect(store.assignments.get(AUTHOR_ID)).toBeNull();
  });

  it('answers 404 author_not_found for unknown authors', async () => {
    const { url } = await mount(createFakeStore());

    const res = await put(`${url}/books/${randomUUID()}/quality-profile`, { profileId: null });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'author_not_found' });
  });

  it('answers 400 unknown_profile for profiles that do not exist', async () => {
    const { url } = await mount(createFakeStore());

    const res = await put(`${url}/books/${AUTHOR_ID}/quality-profile`, {
      profileId: randomUUID(),
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'unknown_profile' });
  });

  it('rejects malformed ids and bodies with 400 invalid_request', async () => {
    const store = createFakeStore();
    const { url } = await mount(store);

    const badId = await put(`${url}/books/not-a-uuid/quality-profile`, { profileId: null });
    expect(badId.status).toBe(400);
    await expect(badId.json()).resolves.toEqual({ error: 'invalid_request' });

    for (const body of [{}, { profileId: 5 }, { profileId: 'nope' }]) {
      const res = await put(`${url}/books/${AUTHOR_ID}/quality-profile`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(store.assignments.size).toBe(0);
  });
});
