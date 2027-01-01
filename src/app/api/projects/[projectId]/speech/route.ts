import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';
import { MAX_SPEECH_CHARS } from '@/modules/assets/application/speech';

const paramsSchema = z.object({ projectId: z.string() });
const speechSchema = z.object({
  text: z.string().min(1).max(MAX_SPEECH_CHARS),
  voice: z.string().min(1).max(100).optional(),
  speed: z.number().positive().max(4).optional(),
  language: z.string().min(2).max(16).optional(),
});

/** Turns text into a generated audio asset (local GGUF engine or TTS endpoint). */
export const POST = apiRoute()
  .params(paramsSchema)
  .body(speechSchema)
  .handler(async (request, context) => {
    const result = await getContainer().commands.synthesizeSpeech(
      { userId: actorOf(context).userId },
      { projectId: context.params.projectId, ...context.body },
      request.signal,
    );
    if (result.isErr()) throw result.error;
    return result.value;
  });
