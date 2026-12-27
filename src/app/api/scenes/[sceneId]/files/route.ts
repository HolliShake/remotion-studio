import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ sceneId: z.string() });

export const GET = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const files = await getContainer().queries.listSceneFiles(
      { userId: actorOf(context).userId },
      context.params.sceneId,
    );
    return { files };
  });
