import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const putSchema = z.object({
  provider: z.enum(['anthropic', 'openai', 'deepseek', 'gemini']),
  /** Omitted: keep the stored key and only change the model. */
  apiKey: z.string().optional(),
  model: z.string().min(1),
});

/** Saves (and live-verifies) a credential user's custom AI provider. */
export const PUT = apiRoute()
  .body(putSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.saveProviderConfig(
      { userId: actorOf(context).userId },
      {
        provider: context.body.provider,
        apiKey: context.body.apiKey,
        model: context.body.model,
      },
    );
    if (result.isErr()) throw result.error;
    return { ok: true };
  });

export const DELETE = apiRoute().handler(async (_request, context) => {
  await getContainer().commands.deleteProviderConfig({ userId: actorOf(context).userId });
  return { ok: true };
});
