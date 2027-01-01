import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ sceneId: z.string() });

/** Queues a preview rebuild for the scene. */
export const POST = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.queuePreview(
      { userId: actorOf(context).userId },
      { sceneId: context.params.sceneId },
    );
    if (result.isErr()) throw result.error;
    return { jobId: result.value.jobId };
  });
