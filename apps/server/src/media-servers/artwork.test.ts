import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../lib/crypto.js';
import {
  createMediaItemArtworkService,
  mediaItemArtworkRoutes,
  type ArtworkFetch,
  type ArtworkFetchResponse,
  type ArtworkItemRow,
  type MediaItemArtworkStore,
} from './artwork.js';

const servers: Server[] = [];

const CREDENTIAL_KEY = 'a'.repeat(64);
const ITEM_ID = randomUUID();
const IMAGE_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

function artworkItemRow(overrides: Partial<ArtworkItemRow> = {}): ArtworkItemRow {
  return {
    serverType: 'jellyfin',
    serverUrl: 'http://jellyfin:8096',
    credential: encryptSecret(CREDENTIAL_KEY, 'jellyfin-token'),
    externalId: 'abc123def456',
    thumbKey: 'tag-primary',
    ...overrides,
  };
}

/** In-memory stand-in for the joined media_items ⋈ media_servers read. */
function createFakeStore(row: ArtworkItemRow | null): MediaItemArtworkStore {
  return { getArtworkItem: vi.fn(async () => row) };
}

function jsonResponse(status: number, contentType: string | null, body: Buffer | string): ArtworkFetchResponse {
  return {
    status,
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? contentType : null) },
    arrayBuffer: async () => {
      const buffer = typeof body === 'string' ? Buffer.from(body) : body;
      const arrayBuffer = new ArrayBuffer(buffer.byteLength);
      new Uint8Array(arrayBuffer).set(buffer);
      return arrayBuffer;
    },
  };
}

interface FetchCall {
  url: string;
  headers?: Record<string, string>;
}

async function mount(
  row: ArtworkItemRow | null,
  fetchImpl: ArtworkFetch,
  // null (not undefined — a default parameter would swallow it) means
  // "no credential key configured".
  credentialKey: string | null = CREDENTIAL_KEY,
): Promise<{ url: string; calls: FetchCall[] }> {
  const calls: FetchCall[] = [];
  const recording: ArtworkFetch = async (target, init) => {
    calls.push({ url: target, headers: init?.headers });
    return fetchImpl(target, init);
  };
  const service = createMediaItemArtworkService({
    store: createFakeStore(row),
    credentialKey: credentialKey ?? undefined,
    fetchImpl: recording,
  });
  const app = express();
  // Mirrors the app.ts mount shape: requireAuth sits outside, the router
  // owns the /items/:mediaItemId/artwork path under /api/v1/media-servers.
  app.use('/api/v1/media-servers', mediaItemArtworkRoutes({ service }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return { url: `http://127.0.0.1:${port}/api/v1/media-servers`, calls };
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

describe('GET /media-servers/items/:mediaItemId/artwork', () => {
  it('proxies the Jellyfin primary image with the 10.x/12.x auth headers', async () => {
    const { url, calls } = await mount(
      artworkItemRow(),
      async () => jsonResponse(200, 'image/jpeg', IMAGE_BYTES),
    );

    const res = await fetch(`${url}/items/${ITEM_ID}/artwork`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('cache-control')).toBe('private, max-age=300');
    expect(Buffer.from(await res.arrayBuffer())).toEqual(IMAGE_BYTES);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      'http://jellyfin:8096/Items/abc123def456/Images/Primary?maxWidth=600',
    );
    expect(calls[0]?.headers?.['X-Emby-Token']).toBe('jellyfin-token');
    expect(calls[0]?.headers?.Authorization).toContain('Token="jellyfin-token"');
  });

  it('resolves Plex thumbs and scopes the token to the issuing host (issue #53 C3)', async () => {
    const cases: Array<{
      thumbKey: string;
      expectedUrl: string;
      sendsToken: boolean;
    }> = [
      {
        thumbKey: '/library/thumb/9.jpg',
        expectedUrl: 'http://plex:32400/library/thumb/9.jpg',
        sendsToken: true,
      },
      { thumbKey: ':/art/r/123', expectedUrl: 'http://plex:32400/:/art/r/123', sendsToken: true },
      {
        thumbKey: 'http://plex:32400/library/absolute/9.jpg',
        expectedUrl: 'http://plex:32400/library/absolute/9.jpg',
        sendsToken: true,
      },
      {
        // A stored thumb comes from the media server and could point the
        // proxy anywhere — the token must not ride along to a foreign host.
        thumbKey: 'https://cdn.plex.tv/thumb/9.jpg',
        expectedUrl: 'https://cdn.plex.tv/thumb/9.jpg',
        sendsToken: false,
      },
    ];
    for (const testCase of cases) {
      const { url, calls } = await mount(
        artworkItemRow({
          serverType: 'plex',
          serverUrl: 'http://plex:32400',
          credential: encryptSecret(CREDENTIAL_KEY, 'plex-token'),
          externalId: '1234',
          thumbKey: testCase.thumbKey,
        }),
        async () => jsonResponse(200, 'image/png', IMAGE_BYTES),
      );

      const res = await fetch(`${url}/items/${ITEM_ID}/artwork`);
      expect(res.status, testCase.thumbKey).toBe(200);
      expect(calls[0]?.url, testCase.thumbKey).toBe(testCase.expectedUrl);
      if (testCase.sendsToken) {
        expect(calls[0]?.headers?.['X-Plex-Token'], testCase.thumbKey).toBe('plex-token');
      } else {
        expect(calls[0]?.headers?.['X-Plex-Token'], testCase.thumbKey).toBeUndefined();
      }
    }
  });

  it('treats an absolute-looking but unparseable thumb as no_artwork', async () => {
    const { url, calls } = await mount(
      artworkItemRow({
        serverType: 'plex',
        serverUrl: 'http://plex:32400',
        credential: encryptSecret(CREDENTIAL_KEY, 'plex-token'),
        externalId: '1234',
        thumbKey: 'http://',
      }),
      async () => jsonResponse(200, 'image/png', IMAGE_BYTES),
    );

    const res = await fetch(`${url}/items/${ITEM_ID}/artwork`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'no_artwork' });
    // The parse failure is caught before any upstream call.
    expect(calls).toHaveLength(0);
  });

  it('answers 404 not_found for unknown items and no_artwork without a thumb', async () => {
    const missing = await mount(null, async () => jsonResponse(200, 'image/jpeg', IMAGE_BYTES));
    const notFound = await fetch(`${missing.url}/items/${ITEM_ID}/artwork`);
    expect(notFound.status).toBe(404);
    await expect(notFound.json()).resolves.toEqual({ error: 'not_found' });

    const thumbless = await mount(
      artworkItemRow({ thumbKey: null }),
      async () => jsonResponse(200, 'image/jpeg', IMAGE_BYTES),
    );
    const noArtwork = await fetch(`${thumbless.url}/items/${ITEM_ID}/artwork`);
    expect(noArtwork.status).toBe(404);
    await expect(noArtwork.json()).resolves.toEqual({ error: 'no_artwork' });
    // The thumb check runs before any upstream call.
    expect(thumbless.calls).toHaveLength(0);
  });

  it('maps an upstream 404 to no_artwork and other statuses to upstream_error', async () => {
    const gone = await mount(
      artworkItemRow(),
      async () => jsonResponse(404, null, 'not found'),
    );
    const notFound = await fetch(`${gone.url}/items/${ITEM_ID}/artwork`);
    expect(notFound.status).toBe(404);
    await expect(notFound.json()).resolves.toEqual({ error: 'no_artwork' });

    const boom = await mount(
      artworkItemRow(),
      async () => jsonResponse(500, null, 'boom'),
    );
    const error = await fetch(`${boom.url}/items/${ITEM_ID}/artwork`);
    expect(error.status).toBe(502);
    await expect(error.json()).resolves.toEqual({ error: 'upstream_error' });
  });

  it('refuses non-image content types and oversized bodies with static codes', async () => {
    const html = await mount(
      artworkItemRow(),
      async () => jsonResponse(200, 'text/html', '<html></html>'),
    );
    const htmlRes = await fetch(`${html.url}/items/${ITEM_ID}/artwork`);
    expect(htmlRes.status).toBe(502);
    await expect(htmlRes.json()).resolves.toEqual({ error: 'unexpected_content_type' });

    const oversized = await mount(artworkItemRow(), async () => ({
      status: 200,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-type'
            ? 'image/jpeg'
            : name.toLowerCase() === 'content-length'
              ? String(11 * 1024 * 1024)
              : null,
      },
      arrayBuffer: async () => new ArrayBuffer(0),
    }));
    const oversizedRes = await fetch(`${oversized.url}/items/${ITEM_ID}/artwork`);
    expect(oversizedRes.status).toBe(502);
    await expect(oversizedRes.json()).resolves.toEqual({ error: 'artwork_too_large' });
  });

  it('classifies upstream failures as unreachable or timeout, never leaking the error', async () => {
    const unreachable = await mount(
      artworkItemRow(),
      async () => {
        throw new TypeError('fetch failed');
      },
    );
    const res = await fetch(`${unreachable.url}/items/${ITEM_ID}/artwork`);
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toEqual({ error: 'upstream_unreachable' });

    const timeout = await mount(
      artworkItemRow(),
      async () => {
        const error = new Error('The operation was aborted due to timeout');
        error.name = 'TimeoutError';
        throw error;
      },
    );
    const timedOut = await fetch(`${timeout.url}/items/${ITEM_ID}/artwork`);
    expect(timedOut.status).toBe(502);
    await expect(timedOut.json()).resolves.toEqual({ error: 'upstream_timeout' });
  });

  it('refuses credential operations with static codes', async () => {
    const noKey = await mount(
      artworkItemRow(),
      async () => jsonResponse(200, 'image/jpeg', IMAGE_BYTES),
      null,
    );
    const noKeyRes = await fetch(`${noKey.url}/items/${ITEM_ID}/artwork`);
    expect(noKeyRes.status).toBe(503);
    await expect(noKeyRes.json()).resolves.toEqual({ error: 'credential_key_required' });

    const noCredential = await mount(
      artworkItemRow({ credential: null }),
      async () => jsonResponse(200, 'image/jpeg', IMAGE_BYTES),
    );
    const noCredentialRes = await fetch(`${noCredential.url}/items/${ITEM_ID}/artwork`);
    expect(noCredentialRes.status).toBe(400);
    await expect(noCredentialRes.json()).resolves.toEqual({ error: 'credential_required' });
  });

  it('rejects malformed ids with 400 invalid_request before touching the store', async () => {
    const store = createFakeStore(artworkItemRow());
    const service = createMediaItemArtworkService({ store, credentialKey: CREDENTIAL_KEY });
    const app = express();
    app.use('/api/v1/media-servers', mediaItemArtworkRoutes({ service }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    servers.push(server);

    const res = await fetch(`http://127.0.0.1:${port}/api/v1/media-servers/items/not-a-uuid/artwork`);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
    expect(store.getArtworkItem).not.toHaveBeenCalled();
  });

  it('treats a Jellyfin item id with unsafe characters as no_artwork, not URL material', async () => {
    const { url, calls } = await mount(
      artworkItemRow({ externalId: '../../admin' }),
      async () => jsonResponse(200, 'image/jpeg', IMAGE_BYTES),
    );

    const res = await fetch(`${url}/items/${ITEM_ID}/artwork`);
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toEqual({ error: 'no_artwork' });
    expect(calls).toHaveLength(0);
  });
});