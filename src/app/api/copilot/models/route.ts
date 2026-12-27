import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

/**
 * The live model list of the signed-in user's Copilot subscription —
 * discovered from the runtime, never hardcoded.
 */
export const GET = apiRoute().handler(async (_request, context) => {
  const result = await getContainer().queries.getCopilotModels({
    userId: actorOf(context).userId,
  });
  return result;
});
