import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ jobId: z.string() });

export const GET = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const job = await getContainer().queries.getJob(
      { userId: actorOf(context).userId },
      context.params.jobId,
    );
    return { job };
  });
