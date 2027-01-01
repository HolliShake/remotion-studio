import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ sceneId: z.string() });
const attachSchema = z.object({
  assetId: z.string(),
  trackId: z.string().optional(),
  startFrame: z.number().int().min(0).optional(),
  volume: z.number().int().min(0).max(100).optional(),
});

/** Places an existing audio asset (upload or generated speech) on the scene timeline. */
export const POST = apiRoute()
  .params(paramsSchema)
  .body(attachSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.attachAudioToScene(
      { userId: actorOf(context).userId },
      { sceneId: context.params.sceneId, ...context.body },
    );
    if (result.isErr()) throw result.error;
    return result.value;
  });
