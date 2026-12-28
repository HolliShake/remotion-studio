import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ sceneId: z.string() });
const patchSchema = z.object({
  title: z.string().min(1).optional(),
  description: z.string().max(500).optional().nullable(),
  fps: z.number().int().min(12).max(240).optional(),
  width: z.number().int().min(16).max(7680).optional(),
  height: z.number().int().min(16).max(4320).optional(),
  durationInFrames: z.number().int().min(1).max(216000).optional(),
  position: z.number().int().min(0).optional(),
});

export const GET = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const scene = await getContainer().queries.getScene(
      { userId: actorOf(context).userId },
      context.params.sceneId,
    );
    const timeline = await getContainer().queries.getSceneTimeline(
      { userId: actorOf(context).userId },
      context.params.sceneId,
    );
    return { scene, timeline };
  });

export const PATCH = apiRoute()
  .params(paramsSchema)
  .body(patchSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.updateScene(
      { userId: actorOf(context).userId },
      { sceneId: context.params.sceneId, ...context.body },
    );
    if (result.isErr()) throw result.error;
    return { ok: true };
  });

export const DELETE = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.deleteScene(
      { userId: actorOf(context).userId },
      { sceneId: context.params.sceneId },
    );
    if (result.isErr()) throw result.error;
    return { ok: true };
  });
