import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { isDomainError } from '@/shared/errors';

const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
});

/**
 * Errors are actionable: a tool error returns `{ code, message, details?,
 * retryable }` as its text block. Domain errors (validation, ownership,
 * conflicts) are not retryable as-is; anything else may be transient.
 */
export const toolError = (error: unknown): CallToolResult => {
  const payload: Record<string, unknown> = {
    code: isDomainError(error) ? error.code : 'INTERNAL',
    message: error instanceof Error ? error.message : 'The tool failed.',
  };
  const issues = isDomainError(error) ? (error as { issues?: unknown }).issues : undefined;
  if (Array.isArray(issues)) payload.details = issues;
  payload.retryable = !isDomainError(error);
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  };
};

/**
 * A handler returns plain data (serialized as text). When it returns an
 * object with a `content` array — e.g. an image, audio or resource block —
 * that MCP tool result is passed through unchanged.
 */
export const asToolResult = (value: unknown): CallToolResult => {
  if (
    value &&
    typeof value === 'object' &&
    'content' in value &&
    Array.isArray((value as { content?: unknown }).content)
  ) {
    return value as CallToolResult;
  }
  return text(value);
};

export type ToolAccess = 'read' | 'write' | 'destructive';

/**
 * Registers one tool, mapping errors to MCP tool errors. The access level is
 * sent as MCP annotations so clients can ask before destructive calls.
 */
export const defineTool = <Shape extends z.ZodRawShape>(
  server: McpServer,
  spec: { name: string; description: string; input: Shape; access?: ToolAccess },
  handler: (args: z.infer<z.ZodObject<Shape>>) => Promise<unknown>,
): void => {
  const access = spec.access ?? 'write';
  server.registerTool(
    spec.name,
    {
      description: spec.description,
      inputSchema: spec.input as z.ZodRawShape,
      annotations: {
        readOnlyHint: access === 'read',
        destructiveHint: access === 'destructive',
      },
    },
    async (args: Record<string, unknown>) => {
      try {
        return asToolResult(await handler(z.object(spec.input).parse(args ?? {})));
      } catch (error) {
        return toolError(error);
      }
    },
  );
};
