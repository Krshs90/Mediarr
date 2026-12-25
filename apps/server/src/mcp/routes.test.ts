/**
 * HTTP-level tests for the MCP endpoint (issues #216/#217): the stateless
 * Streamable HTTP wiring on a bare express app behind the real requireAuth
 * chain — the bearer resolver stands in for the token service, which is
 * slice A's tested surface — with the SDK's own client driving the protocol
 * paths, exactly as an agent would. Slice C's read tools register through
 * the real createMcpServer over neutral stub deps, so these tests prove the
 * wire registration shape and both auth paths end to end.
 */
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import { SESSION_COOKIE } from '@mediarr/shared';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { requireAuth } from '../auth/middleware.js';
import { createSession, type SessionData, type SessionStore } from '../auth/sessions.js';
import type { Logger } from '../lib/logger.js';
import { SERVER_VERSION } from '../version.js';
import { createMcpServer, MCP_INSTRUCTIONS, MCP_SERVER_NAME } from './server.js';
import { mcpAuthContext } from './auth.js';
import type { McpToolDeps } from './tools.js';
import { mcpRoutes } from './routes.js';

const servers: Server[] = [];

const USER_ID = randomUUID();
const AGENT_TOKEN = `mdr_${'a'.repeat(43)}`;
const MCP_ACCEPT = 'application/json, text/event-stream';

const AGENT_SESSION: SessionData = {
  userId: USER_ID,
  username: 'agent-owner',
  role: 'user',
  epoch: '0',
  createdAt: '2026-12-19T00:00:00.000Z',
};

function fakeSessionStore(): SessionStore {
  const data = new Map<string, string>();
  return {
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
    },
    async del(key) {
      data.delete(key);
    },
  };
}

/**
 * Neutral tool deps for the registration-level assertions: every store
 * answers empty and the unconfigured providers are null, so createMcpServer
 * registers the six read tools without touching anything real. Each tool's
 * behaviour is tools.test.ts's job.
 */
function stubToolDeps(): McpToolDeps {
  return {
    librarySearch: { search: async () => ({ results: [], truncated: false }) },
    tvSeriesStore: { getSeriesDetail: async () => null },
    tvCalendarStore: {
      listEpisodesInWindow: async () => [],
      listMissingEpisodes: async () => [],
    },
    movieLibraryStore: { getMovie: async () => null },
    musicLibraryStore: {
      getArtistWithAlbums: async () => null,
      getAlbumWithTracks: async () => null,
    },
    booksLibraryStore: {
      getAuthorWithBooks: async () => null,
      getBookWithEditions: async () => null,
    },
    tvMetadataProvider: null,
    movieMetadataProvider: null,
    musicMetadataProvider: {
      searchArtists: async () => [],
      getArtist: async () => null,
      getAlbum: async () => null,
      getRelease: async () => null,
    },
    booksMetadataProvider: {
      searchBooks: async () => [],
      getAuthor: async () => null,
      getWork: async () => null,
      getEdition: async () => null,
    },
    logger: { error: vi.fn() } as unknown as Logger,
  };
}

function initializeBody(id = 1) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'mediarr-test', version: '0.0.0' },
    },
  };
}

async function mount(createServer?: () => McpServer): Promise<{
  url: string;
  live: Set<string>;
  sessionStore: SessionStore;
}> {
  const sessionStore = fakeSessionStore();
  // The bearer resolver stands in for the token service: AGENT_TOKEN
  // resolves, everything else — including a token removed from `live` to
  // simulate revocation — does not.
  const live = new Set([AGENT_TOKEN]);
  const resolveSession = async (plaintext: string): Promise<SessionData | null> =>
    live.has(plaintext) ? AGENT_SESSION : null;
  const app = express();
  // Mirrors app.ts: JSON bodies parsed before the routers run.
  app.use(express.json());
  app.use(cookieParser());
  app.use(
    '/api/v1/mcp',
    requireAuth(sessionStore, resolveSession),
    mcpAuthContext(),
    mcpRoutes({ createServer: createServer ?? (() => createMcpServer(stubToolDeps())) }),
  );
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return { url: `http://127.0.0.1:${port}/api/v1/mcp`, live, sessionStore };
}

function sdkClient(url: string) {
  const client = new Client({ name: 'mediarr-test-client', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${AGENT_TOKEN}` } },
  });
  return { client, transport };
}

// callTool's return is a union with a task-style { toolResult } variant;
// the index-signature shape accepts both, and the tools under test always
// answer with text content.
function jsonText(result: Record<string, unknown>): unknown {
  const parts = Array.isArray(result.content) ? result.content : [];
  const text = parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('');
  return JSON.parse(text);
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

describe('MCP endpoint (issue #216)', () => {
  it('completes initialize + tools/list over HTTP with a bearer token', async () => {
    const { url } = await mount();
    const { client, transport } = sdkClient(url);
    await client.connect(transport);

    expect(client.getServerVersion()).toEqual({
      name: MCP_SERVER_NAME,
      version: SERVER_VERSION,
    });
    expect(client.getInstructions()).toBe(MCP_INSTRUCTIONS);
    // Slice C's read tools, registered through the real factory: the wire
    // shape (names, converted input schemas, annotations) is what agents
    // see. Mutation tools land in slices D/E.
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toEqual([
      'search_library',
      'get_item',
      'get_calendar',
      'get_missing',
      'search_metadata',
      'search_releases',
    ]);
    for (const tool of tools.tools) {
      expect(tool.annotations).toEqual({ readOnlyHint: true });
    }
    expect(
      Object.keys(
        tools.tools.find((tool) => tool.name === 'search_library')?.inputSchema?.properties ?? {},
      ),
    ).toEqual(['query', 'module', 'limit']);

    // The bearer path reaches real tool execution end to end.
    const missing = await client.callTool({ name: 'get_missing', arguments: {} });
    expect(jsonText(missing)).toEqual({ episodes: [], total: 0, truncated: false });

    await client.close();
  });

  it('authenticates a cookie session and runs a read tool through it', async () => {
    const { url, sessionStore } = await mount();
    // A real session row in the store, minted through the same helper the
    // login route uses — the cookie path is the browser half of the dual
    // auth model, and it must reach the tools exactly like a bearer token.
    const { token } = await createSession(sessionStore, {
      userId: USER_ID,
      username: AGENT_SESSION.username,
      role: AGENT_SESSION.role,
      epoch: AGENT_SESSION.epoch,
    });
    const client = new Client({ name: 'mediarr-test-client', version: '0.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { cookie: `${SESSION_COOKIE}=${token}` } },
    });
    await client.connect(transport);

    const missing = await client.callTool({ name: 'get_missing', arguments: {} });
    expect(jsonText(missing)).toEqual({ episodes: [], total: 0, truncated: false });

    await client.close();
  });

  it('rejects missing, invalid, and revoked tokens with the REST 401 envelope', async () => {
    const { url, live } = await mount();
    const post = (headers: Record<string, string>) =>
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: MCP_ACCEPT, ...headers },
        body: JSON.stringify(initializeBody()),
      });

    const missing = await post({});
    expect(missing.status).toBe(401);
    await expect(missing.json()).resolves.toEqual({ error: 'unauthenticated' });

    const invalid = await post({ authorization: 'Bearer mdr_not-a-real-token' });
    expect(invalid.status).toBe(401);
    await expect(invalid.json()).resolves.toEqual({ error: 'unauthenticated' });

    // Revoking the token ends it immediately — slice A's semantics, visible
    // here through the same chain.
    live.delete(AGENT_TOKEN);
    const revoked = await post({ authorization: `Bearer ${AGENT_TOKEN}` });
    expect(revoked.status).toBe(401);
    await expect(revoked.json()).resolves.toEqual({ error: 'unauthenticated' });
  });

  it('serves the standalone SSE stream on GET and tears down on DELETE', async () => {
    const { url } = await mount();
    const controller = new AbortController();
    try {
      const get = await fetch(url, {
        headers: {
          accept: 'text/event-stream',
          authorization: `Bearer ${AGENT_TOKEN}`,
        },
        signal: controller.signal,
      });
      expect(get.status).toBe(200);
      expect(get.headers.get('content-type')).toContain('text/event-stream');
    } finally {
      controller.abort();
    }

    // Stateless DELETE is a no-op teardown that still answers 200.
    const del = await fetch(url, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${AGENT_TOKEN}` },
    });
    expect(del.status).toBe(200);
  });

  it('answers 405 with an Allow header for other methods', async () => {
    const { url } = await mount();
    const put = await fetch(url, {
      method: 'PUT',
      headers: { authorization: `Bearer ${AGENT_TOKEN}` },
    });
    expect(put.status).toBe(405);
    expect(put.headers.get('allow')).toContain('POST');
  });

  it('forwards the auth context to tool handlers via extra.authInfo', async () => {
    // A probe server factory exercises the whole adapter→transport→handler
    // chain the tool slices (C/D/E) will build on. The factory shape matters:
    // the stateless handler builds one server per request and tears it down
    // when that request's response closes, so a single shared instance would
    // be closed mid-flight by an earlier request's cleanup.
    const probe = (): McpServer => {
      const server = new McpServer({ name: MCP_SERVER_NAME, version: SERVER_VERSION });
      server.tool('whoami', (extra) => ({
        content: [{ type: 'text', text: JSON.stringify(extra.authInfo ?? null) }],
      }));
      return server;
    };
    const { url } = await mount(probe);
    const { client, transport } = sdkClient(url);
    await client.connect(transport);

    const result = await client.callTool({ name: 'whoami', arguments: {} });
    expect(jsonText(result)).toEqual({
      token: 'api-token',
      clientId: 'mediarr',
      scopes: [],
      extra: { userId: USER_ID, username: 'agent-owner', role: 'user' },
    });

    await client.close();
  });
});
