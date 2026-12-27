import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';
import { ITEM_EFFECTS } from '@/modules/effects/domain/effects-catalog';

const paramsSchema = z.object({ itemId: z.string() });

/** Move, resize, edit the prompt, select effects or tweak trim and volume. */
const patchSchema = z
  .object({
    startFrame: z.number().int().min(0).optional(),
    durationInFrames: z.number().int().min(3).optional(),
    prompt: z.string().optional(),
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
  })
  .refine(
    (value) =>
      value.startFrame !== undefined ||
      value.durationInFrames !== undefined ||
      value.prompt !== undefined ||
      value.trimStartFrame !== undefined ||
      value.volume !== undefined ||
      value.effects !== undefined,
    { message: 'At least one field is required.' },
  );

export const GET = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const item = await getContainer().queries.getTrackItem(
      { userId: actorOf(context).userId },
      context.params.itemId,
    );
    return { item };
  });

export const PATCH = apiRoute()
  .params(paramsSchema)
  .body(patchSchema)
  .handler(async (_request, context) => {
    const { itemId } = context.params;
    const actor = { userId: actorOf(context).userId };
    const container = getContainer();

    if (context.body.prompt !== undefined) {
      const result = await container.commands.updateTrackItemPrompt(actor, {
        itemId,
        prompt: context.body.prompt,
      });
      if (result.isErr()) throw result.error;
    }
    if (context.body.effects !== undefined) {
      const result = await container.commands.updateTrackItemEffects(actor, {
        itemId,
        effects: context.body.effects,
      });
      if (result.isErr()) throw result.error;
    }
    const geometryOnly = {
      startFrame: context.body.startFrame,
      durationInFrames: context.body.durationInFrames,
    };
    if (geometryOnly.startFrame !== undefined && geometryOnly.durationInFrames !== undefined) {
      const result = await container.commands.resizeTrackItem(actor, {
        itemId,
        startFrame: geometryOnly.startFrame,
        durationInFrames: geometryOnly.durationInFrames,
      });
      if (result.isErr()) throw result.error;
    } else if (geometryOnly.startFrame !== undefined) {
      const result = await container.commands.moveTrackItem(actor, {
        itemId,
        startFrame: geometryOnly.startFrame,
      });
      if (result.isErr()) throw result.error;
    }
    if (context.body.trimStartFrame !== undefined || context.body.volume !== undefined) {
      const result = await container.commands.updateTrackItemSettings(actor, {
        itemId,
        trimStartFrame: context.body.trimStartFrame,
        volume: context.body.volume,
      });
      if (result.isErr()) throw result.error;
    }
    return { ok: true };
  });

export const DELETE = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.deleteTrackItem(
      { userId: actorOf(context).userId },
      { itemId: context.params.itemId },
    );
    if (result.isErr()) throw result.error;
    return { ok: true };
  });
