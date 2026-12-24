import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { createBookManagementService } from './service.js';
import { bookManagementRoutes } from './routes.js';
import type { BookAdminStore } from './store.js';

const servers: Server[] = [];

/** In-memory stand-in mirroring the real store's write-what-exists contract. */
function createFakeStore(): BookAdminStore & {
  authors: Map<string, boolean>;
  books: Map<string, boolean>;
} {
  const authors = new Map<string, boolean>();
  const books = new Map<string, boolean>();
  return {
    authors,
    books,
    async setAuthorMonitored(id, monitored) {
      if (!authors.has(id)) return false;
      authors.set(id, monitored);
      return true;
    },
    async setBookMonitored(id, monitored) {
      if (!books.has(id)) return false;
      books.set(id, monitored);
      return true;
    },
    async getBook(id) {
      return books.has(id) ? { id } : null;
    },
  };
}

async function mount(store: ReturnType<typeof createFakeStore>): Promise<string> {
  const service = createBookManagementService({ store });
  const app = express();
  app.use(express.json());
  // Mirrors the app.ts mount shape: the router owns the
  // /authors/:authorId/... and /books/:bookId/... paths under /api/v1/books.
  app.use('/books', bookManagementRoutes({ service }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

// Real UUIDs: the routes validate the param against z.string().uuid()
// before the service ever sees it.
const AUTHOR_ID = randomUUID();
const BOOK_ID = randomUUID();

// Deliberately un-annotated: the express `Response` imported above shadows
// the global fetch response type, so inference keeps the two apart.
function put(url: string, body: unknown) {
  return fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('PUT /books/authors/:authorId/monitored', () => {
  it('toggles monitoring and round-trips through the store', async () => {
    const store = createFakeStore();
    store.authors.set(AUTHOR_ID, true);
    const url = await mount(store);

    const res = await put(`${url}/books/authors/${AUTHOR_ID}/monitored`, { monitored: false });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ authorId: AUTHOR_ID, monitored: false });
    expect(store.authors.get(AUTHOR_ID)).toBe(false);
  });

  it('answers 404 author_not_found for unknown authors', async () => {
    const url = await mount(createFakeStore());

    const res = await put(`${url}/books/authors/${AUTHOR_ID}/monitored`, { monitored: false });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'author_not_found' });
  });

  it('rejects malformed ids and bodies with 400 invalid_request', async () => {
    const store = createFakeStore();
    store.authors.set(AUTHOR_ID, true);
    const url = await mount(store);

    const badId = await put(`${url}/books/authors/not-a-uuid/monitored`, { monitored: false });
    expect(badId.status).toBe(400);
    await expect(badId.json()).resolves.toEqual({ error: 'invalid_request' });

    for (const body of [{}, { monitored: 'yes' }, { monitored: 1 }, { monitored: null }]) {
      const res = await put(`${url}/books/authors/${AUTHOR_ID}/monitored`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(store.authors.get(AUTHOR_ID)).toBe(true);
  });
});

describe('PUT /books/books/:bookId/monitored', () => {
  it('toggles monitoring and round-trips through the store', async () => {
    const store = createFakeStore();
    store.books.set(BOOK_ID, true);
    const url = await mount(store);

    const res = await put(`${url}/books/books/${BOOK_ID}/monitored`, { monitored: false });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ bookId: BOOK_ID, monitored: false });
    expect(store.books.get(BOOK_ID)).toBe(false);
  });

  it('answers 404 book_not_found for unknown books', async () => {
    const url = await mount(createFakeStore());

    const res = await put(`${url}/books/books/${BOOK_ID}/monitored`, { monitored: false });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'book_not_found' });
  });

  it('rejects malformed ids and bodies with 400 invalid_request', async () => {
    const store = createFakeStore();
    store.books.set(BOOK_ID, true);
    const url = await mount(store);

    const badId = await put(`${url}/books/books/not-a-uuid/monitored`, { monitored: false });
    expect(badId.status).toBe(400);
    await expect(badId.json()).resolves.toEqual({ error: 'invalid_request' });

    for (const body of [{}, { monitored: 'yes' }, { monitored: 1 }, { monitored: null }]) {
      const res = await put(`${url}/books/books/${BOOK_ID}/monitored`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(store.books.get(BOOK_ID)).toBe(true);
  });
});