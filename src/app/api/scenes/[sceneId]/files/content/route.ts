import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ sceneId: z.string() });
const querySchema = z.object({ path: z.string().min(1) });

export const GET = apiRoute()
  .params(paramsSchema)
  .query(querySchema)
  .handler(async (_request, context) => {
    const content = await getContainer().queries.getSceneFileContent(
      { userId: actorOf(context).userId },
      context.params.sceneId,
      context.query.path,
    );
    return { content };
  });
