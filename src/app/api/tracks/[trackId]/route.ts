import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';
import { TRANSITION_EFFECTS } from '@/modules/effects/domain/effects-catalog';

const paramsSchema = z.object({ trackId: z.string() });

/** 'none' clears the transition; the rest must exist in the catalog. */
const transitionSchema = z
  .enum(['none', ...TRANSITION_EFFECTS.map((effect) => effect.id)] as [string, ...string[]])
  .nullable();

const patchSchema = z.object({
  title: z.string().min(1).max(40).optional(),
  muted: z.boolean().optional(),
  position: z.number().int().min(0).optional(),
  /** Audio mixer: track gain in percent (0-150). */
  volume: z.number().int().min(0).max(150).optional(),
  /** Audio mixer: solo flag. */
  solo: z.boolean().optional(),
  /** Lock: blocks every edit to the track's clips. */
  locked: z.boolean().optional(),
  transition: transitionSchema.optional(),
});

export const PATCH = apiRoute()
  .params(paramsSchema)
  .body(patchSchema)
  .handler(async (_request, context) => {
    const { transition, ...rest } = context.body;
    const result = await getContainer().commands.updateTrack(
      { userId: actorOf(context).userId },
      {
        trackId: context.params.trackId,
        ...rest,
        ...(transition !== undefined
          ? { transition: transition === 'none' ? null : transition }
          : {}),
      },
    );
    if (result.isErr()) throw result.error;
    return { ok: true };
  });

export const DELETE = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.deleteTrack(
      { userId: actorOf(context).userId },
      { trackId: context.params.trackId },
    );
    if (result.isErr()) throw result.error;
    return { ok: true };
  });
