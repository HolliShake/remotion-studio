import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

/** The user's built-in MCP token (created on first use). */
export const GET = apiRoute().handler(async (_request, context) => {
  return getContainer().queries.getOrCreateMcpToken({ userId: actorOf(context).userId });
});

/** Rotates the token; connected MCP clients must update it. */
export const POST = apiRoute().handler(async (_request, context) => {
  const result = await getContainer().commands.regenerateMcpToken({
    userId: actorOf(context).userId,
  });
  if (result.isErr()) throw result.error;
  return result.value;
});
