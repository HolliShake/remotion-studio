import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
});

const toolError = (message: string) => ({
  isError: true as const,
  content: [{ type: 'text' as const, text: message }],
});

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
        return text(await handler(z.object(spec.input).parse(args ?? {})));
      } catch (error) {
        return toolError(error instanceof Error ? error.message : 'The tool failed.');
      }
    },
  );
};
