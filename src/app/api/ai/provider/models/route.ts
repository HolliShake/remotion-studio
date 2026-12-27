import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const bodySchema = z.object({
  provider: z.enum(['anthropic', 'openai', 'deepseek', 'gemini']),
  /** Omitted: use the stored key. */
  apiKey: z.string().optional(),
});

/** Lists a provider's models live — with the entered key or the stored one. */
export const POST = apiRoute()
  .body(bodySchema)
  .handler(async (_request, context) => {
    const container = getContainer();
    let apiKey = context.body.apiKey?.trim() ?? '';
    if (apiKey.length === 0) {
      const stored = await container.aiSettings.providerConfigs.findByUser(actorOf(context).userId);
      apiKey = stored?.decryptKey() ?? '';
    }
    const models = await container.queries.listProviderModels(context.body.provider, apiKey);
    return { models };
  });
