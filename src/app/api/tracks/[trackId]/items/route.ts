import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';
import { ITEM_EFFECTS } from '@/modules/effects/domain/effects-catalog';

const paramsSchema = z.object({ trackId: z.string() });
const createItemSchema = z.object({
  source: z.enum(['prompt', 'asset', 'scene']),
  prompt: z.string().optional().nullable(),
  assetId: z.string().optional().nullable(),
  refSceneId: z.string().optional().nullable(),
  startFrame: z.number().int().min(0),
  durationInFrames: z.number().int().min(3),
  trimStartFrame: z.number().int().min(0).optional(),
  volume: z.number().int().min(0).max(100).optional(),
  effects: z
    .array(
      z.string().refine((id) => ITEM_EFFECTS.some((e) => e.id === id), {
        message: 'Unknown effect id.',
      }),
    )
    .max(6)
    .optional(),
});

export const POST = apiRoute()
  .params(paramsSchema)
  .body(createItemSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.createTrackItem(
      { userId: actorOf(context).userId },
      { trackId: context.params.trackId, ...context.body },
    );
    if (result.isErr()) throw result.error;
    return { itemId: result.value.itemId };
  });
