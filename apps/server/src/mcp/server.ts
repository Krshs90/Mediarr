/**
 * MCP server identity and tool registry (issue #216).
 *
 * The endpoint is stateless Streamable HTTP (see routes.ts): every request
 * gets a fresh server + transport pair, so nothing here may hold per-client
 * state. Slices C/D/E register the read/add/manage tools on the server this
 * factory returns; until then tools/list answers with the empty registry.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SERVER_VERSION } from '../version.js';

/** The name clients see in the initialize response. */
export const MCP_SERVER_NAME = 'mediarr';

/**
 * Usage guidance handed to connecting agents at initialize time. It must
 * stay honest about what the endpoint actually does — the tool loop arrives
 * with slices C/D/E, and this text grows with them.
 */
export const MCP_INSTRUCTIONS = [
  'Mediarr is a self-hosted media management suite (TV, movies, music, books).',
  'Authenticate with a per-user API token sent as `Authorization: Bearer <token>`; tokens are created and revoked in the web UI under Settings.',
  'This endpoint is stateless: every POST is an independent JSON-RPC exchange, and no Mcp-Session-Id is issued or expected.',
].join(' ');

export function createMcpServer(): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: SERVER_VERSION },
    {
      instructions: MCP_INSTRUCTIONS,
      // Declaring the tools capability makes the SDK register the
      // tools/list + tools/call handlers eagerly. Without it they register
      // lazily on the first tool() call, so an empty registry would answer
      // tools/list with -32601 "Method not found" instead of an empty list —
      // agents would see a broken server until slices C/D/E land.
      capabilities: { tools: { listChanged: true } },
    },
  );
  // Tool registrations for slices C/D/E land here; tools/list answers with
  // the empty registry until the first one ships.
  return server;
}
