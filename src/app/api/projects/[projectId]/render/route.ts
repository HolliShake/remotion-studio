import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ projectId: z.string() });

/** Queues a whole-project export (all scenes in `position` order). */
export const POST = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.exportProject(
      { userId: actorOf(context).userId },
      { projectId: context.params.projectId },
    );
    if (result.isErr()) throw result.error;
    return { jobId: result.value.jobId };
  });
