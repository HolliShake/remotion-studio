import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ jobId: z.string() });

export const POST = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.cancelJob(
      { userId: actorOf(context).userId },
      { jobId: context.params.jobId },
    );
    if (result.isErr()) throw result.error;
    return { ok: true };
  });
