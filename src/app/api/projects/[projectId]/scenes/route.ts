import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ projectId: z.string() });
const createSceneSchema = z.object({
  title: z.string().min(1),
  description: z.string().max(500).optional().nullable(),
  fps: z.number().int().min(12).max(240).optional(),
  width: z.number().int().min(16).max(7680).optional(),
  height: z.number().int().min(16).max(4320).optional(),
  durationInFrames: z.number().int().min(1).max(216000).optional(),
});

export const GET = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const scenes = await getContainer().queries.listScenes(
      { userId: actorOf(context).userId },
      context.params.projectId,
    );
    return { scenes };
  });

export const POST = apiRoute()
  .params(paramsSchema)
  .body(createSceneSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.createScene(
      { userId: actorOf(context).userId },
      {
        projectId: context.params.projectId,
        title: context.body.title,
        description: context.body.description ?? null,
        fps: context.body.fps,
        width: context.body.width,
        height: context.body.height,
        durationInFrames: context.body.durationInFrames,
      },
    );
    if (result.isErr()) throw result.error;
    return { scene: result.value };
  });
