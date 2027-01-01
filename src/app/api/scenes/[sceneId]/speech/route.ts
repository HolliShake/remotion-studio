import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';
import { MAX_SPEECH_CHARS } from '@/modules/assets/application/speech';

const paramsSchema = z.object({ sceneId: z.string() });
const speakSchema = z.object({
  text: z.string().min(1).max(MAX_SPEECH_CHARS),
  trackId: z.string().optional(),
  startFrame: z.number().int().min(0).optional(),
  voice: z.string().min(1).max(100).optional(),
  speed: z.number().positive().max(4).optional(),
  language: z.string().min(2).max(16).optional(),
});

/** Synthesizes speech and attaches it to the scene's audio track in one step. */
export const POST = apiRoute()
  .params(paramsSchema)
  .body(speakSchema)
  .handler(async (request, context) => {
    const result = await getContainer().commands.speakInScene(
      { userId: actorOf(context).userId },
      { sceneId: context.params.sceneId, ...context.body },
      request.signal,
    );
    if (result.isErr()) throw result.error;
    return result.value;
  });
