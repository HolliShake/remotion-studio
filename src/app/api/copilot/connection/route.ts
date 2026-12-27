import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const patchSchema = z.object({ modelId: z.string().min(1).nullable() });

/**
 * GitHub-login users are connected automatically (the OAuth token is synced
 * into the Copilot connection); there is no manual connect step anymore.
 * PATCH only selects which subscription model writes items.
 */
export const GET = apiRoute().handler(async (_request, context) => {
  const connection = await getContainer().queries.getCopilotConnection({
    userId: actorOf(context).userId,
  });
  return { connection };
});

export const PATCH = apiRoute()
  .body(patchSchema)
  .handler(async (_request, context) => {
    await getContainer().commands.selectCopilotModel(
      { userId: actorOf(context).userId },
      context.body.modelId,
    );
    return { ok: true };
  });
