import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ sceneId: z.string() });
const createTrackSchema = z.object({
  type: z.enum(['audio', 'video']),
});

export const GET = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const timeline = await getContainer().queries.getSceneTimeline(
      { userId: actorOf(context).userId },
      context.params.sceneId,
    );
    return { timeline };
  });

export const POST = apiRoute()
  .params(paramsSchema)
  .body(createTrackSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.createTrack(
      { userId: actorOf(context).userId },
      { sceneId: context.params.sceneId, type: context.body.type },
    );
    if (result.isErr()) throw result.error;
    return { trackId: result.value.trackId };
  });
