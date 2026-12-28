import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ projectId: z.string() });
const patchSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().max(500).optional().nullable(),
  /** The project-level prompt one agent plans every scene from. */
  prompt: z.string().max(8000).optional().nullable(),
});

export const GET = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const { projectId } = context.params;
    const project = await getContainer().queries.getProject(
      { userId: actorOf(context).userId },
      projectId,
    );
    return { project };
  });

export const PATCH = apiRoute()
  .params(paramsSchema)
  .body(patchSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.updateProject(
      { userId: actorOf(context).userId },
      { projectId: context.params.projectId, ...context.body },
    );
    if (result.isErr()) throw result.error;
    return { ok: true };
  });

export const DELETE = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.deleteProject(
      { userId: actorOf(context).userId },
      { projectId: context.params.projectId },
    );
    if (result.isErr()) throw result.error;
    return { ok: true };
  });
