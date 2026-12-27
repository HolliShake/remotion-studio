import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ itemId: z.string() });

/** Queues an agent or audio job for the item and returns 202. */
export const POST = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.queueGenerateItem(
      { userId: actorOf(context).userId },
      { itemId: context.params.itemId },
    );
    if (result.isErr()) throw result.error;
    return { jobId: result.value.jobId };
  });
