import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ projectId: z.string() });

/**
 * One agent, one project prompt: plans every scene, creates the items and
 * queues their generation jobs (the plan runs as the returned job).
 */
export const POST = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.queueProjectAutopilot(
      { userId: actorOf(context).userId },
      { projectId: context.params.projectId },
    );
    if (result.isErr()) throw result.error;
    return result.value;
  });
