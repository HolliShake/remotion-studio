import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { getContainer } from '@/server/container';
import { env } from '@/env';
import { createStudioMcpServer } from '@/modules/mcp/server/studio-mcp-server';

/**
 * The studio's built-in MCP endpoint (Streamable HTTP, stateless mode).
 * Clients authenticate with the personal token from AI settings:
 *   Authorization: Bearer mcp_…
 *
 * One transport + server per request: no session state to clean up, and it
 * works behind Next.js route handlers directly.
 */
export async function POST(request: Request): Promise<Response> {
  const header = request.headers.get('authorization') ?? '';
  const token = header.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token) {
    return Response.json(
      { error: 'UNAUTHORIZED', message: 'Pass the MCP token: Authorization: Bearer mcp_…' },
      { status: 401 },
    );
  }

  const container = getContainer();
  const actor = await container.aiSettings.resolveMcpActor(token);
  if (!actor) {
    return Response.json(
      { error: 'UNAUTHORIZED', message: 'Unknown MCP token. Regenerate it in AI settings.' },
      { status: 401 },
    );
  }

  const server = createStudioMcpServer(container, actor);
  const transport = new WebStandardStreamableHTTPServerTransport({
    // Stateless: every request is standalone, safe with multiple clients.
    sessionIdGenerator: undefined,
    // upload_asset sends files as base64 (+33%): allow the studio's own upload
    // cap instead of the SDK's 4 MB default.
    maxRequestBodySize: Math.ceil((env.MAX_UPLOAD_MB * 1024 * 1024 * 4) / 3) + 1024 * 1024,
  });
  await server.connect(transport);
  // Note: no close here — the response body streams lazily, and closing the
  // server early would cut the SSE stream before it is flushed.
  return transport.handleRequest(request);
}

/** Stateless streamable HTTP has no server-initiated SSE channel. */
export async function GET(): Promise<Response> {
  return Response.json(
    { error: 'METHOD_NOT_ALLOWED', message: 'This MCP server is stateless; POST only.' },
    { status: 405 },
  );
}

export async function DELETE(): Promise<Response> {
  return Response.json(
    { error: 'METHOD_NOT_ALLOWED', message: 'This MCP server is stateless; no sessions.' },
    { status: 405 },
  );
}
