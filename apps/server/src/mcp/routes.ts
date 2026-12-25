/**
 * MCP endpoint (issue #216): stateless Streamable HTTP on the existing
 * Express server. Mounted behind requireAuth (cookie session or bearer API
 * token), so every request arrives with req.session populated and
 * mcpAuthContext has attached the SDK's AuthInfo.
 *
 * Stateless design (owner decision, recorded on #216): no Mcp-Session-Id is
 * generated, validated or returned. The SDK requires a fresh transport per
 * request in this mode, so the handler builds a transport + server pair per
 * request and tears both down when the client hangs up.
 *
 * Express 5 body parsing: the app's global express.json() has already
 * consumed POST bodies, and the SDK transport documents a pre-parsed-body
 * path (the third handleRequest argument), so req.body goes straight to it —
 * no raw-body route, and the 1mb JSON limit applies like every other REST
 * route. The SDK owns method dispatch: POST carries JSON-RPC messages, GET
 * opens the standalone SSE stream, DELETE terminates (a stateless no-op
 * answering 200), and anything else answers 405.
 */
import type { RequestHandler } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

export interface McpRoutesOptions {
  /**
   * Server factory. Production wiring passes one over the tool deps
   * (createMcpServer); tests inject one with a probe tool to assert the
   * auth context reaches tool handlers. The handler builds one server per
   * request and tears it down when that request's response closes.
   */
  createServer: () => McpServer;
}

export function mcpRoutes(options: McpRoutesOptions): RequestHandler {
  const { createServer } = options;
  return async (req, res) => {
    const transport = new StreamableHTTPServerTransport({
      // Explicitly stateless: no session id is generated or expected.
      sessionIdGenerator: undefined,
    });
    const server = createServer();
    // GET streams outlive this handler's await; release both halves when the
    // client disconnects, whatever the reason. Best-effort: the connection
    // may already be gone.
    res.on('close', () => {
      void Promise.allSettled([transport.close(), server.close()]);
    });
    try {
      await server.connect(transport);
      // parsedBody: the global express.json() ran before this mount.
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      // handleRequest answers every protocol error itself (400/405/406/413/
      // 415); a throw from here is wiring failure — surface it like the REST
      // error path, then let the app error middleware log it.
      if (!res.headersSent) {
        res.status(500).json({ error: 'internal_error' });
      } else {
        res.end();
      }
      throw error;
    }
  };
}
