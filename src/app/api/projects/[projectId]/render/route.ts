import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';
import { PROJECT_EXPORT_PRESET_IDS } from '@/modules/render/domain/project-export-presets';

const paramsSchema = z.object({ projectId: z.string() });
const bodySchema = z
  .object({ preset: z.enum(PROJECT_EXPORT_PRESET_IDS).default('desktop') })
  .optional();

/** Queues a whole-project export (all scenes in `position` order). */
export const POST = apiRoute()
  .params(paramsSchema)
  .body(bodySchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.exportProject(
      { userId: actorOf(context).userId },
      { projectId: context.params.projectId, preset: context.body?.preset },
    );
    if (result.isErr()) throw result.error;
    return { jobId: result.value.jobId };
  });
