/**
 * MCP server identity and tool registry (issues #216/#217).
 *
 * The endpoint is stateless Streamable HTTP (see routes.ts): every request
 * gets a fresh server + transport pair, so nothing here may hold per-client
 * state. Slice C registers the read tools on the server this factory
 * returns; the add/manage tools of slices D/E register here too.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SERVER_VERSION } from '../version.js';
import { createMcpTools, type McpToolDeps } from './tools.js';

/** The name clients see in the initialize response. */
export const MCP_SERVER_NAME = 'mediarr';

/**
 * Usage guidance handed to connecting agents at initialize time. It must
 * stay honest about what the endpoint actually does — the mutation half of
 * the tool loop arrives with slices D/E, and this text grows with them.
 */
export const MCP_INSTRUCTIONS = [
  'Mediarr is a self-hosted media management suite (TV, movies, music, books).',
  'Authenticate with a per-user API token sent as `Authorization: Bearer <token>`; tokens are created and revoked in the web UI under Settings.',
  'This endpoint is stateless: every POST is an independent JSON-RPC exchange, and no Mcp-Session-Id is issued or expected.',
  'Read tools are available: search_library, get_item, get_calendar, get_missing, search_metadata and search_releases. A failing tool answers an isError result whose text is a static reason code.',
].join(' ');

export function createMcpServer(deps: McpToolDeps): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: SERVER_VERSION },
    {
      instructions: MCP_INSTRUCTIONS,
      // Declaring the tools capability makes the SDK register the
      // tools/list + tools/call handlers eagerly. Without it they register
      // lazily on the first tool() call, so an empty registry would answer
      // tools/list with -32601 "Method not found" instead of an empty list.
      capabilities: { tools: { listChanged: true } },
    },
  );
  for (const tool of createMcpTools(deps)) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: { readOnlyHint: true },
      },
      // The SDK delivers args pre-validated against the tool's schema and
      // calls zero-argument tools with undefined; the re-parse inside each
      // handler types the internals. The cast bridges the untyped loop.
      (args) => tool.run((args ?? {}) as Record<string, unknown>),
    );
  }
  return server;
}
