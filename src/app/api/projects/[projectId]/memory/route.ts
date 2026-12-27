import { z } from 'zod';
import { NotFoundError } from '@/shared/errors';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ projectId: z.string() });
const putSchema = z.object({ content: z.string().max(200_000) });

/** memory.md — the project's agent memory, readable and editable. */
export const GET = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const project = await getContainer().queries.getProject(
      { userId: actorOf(context).userId },
      context.params.projectId,
    );
    const memory = await getContainer().workspace.readMemoryFile(project.projectAbsPath);
    return { content: memory };
  });

export const PUT = apiRoute()
  .params(paramsSchema)
  .body(putSchema)
  .handler(async (_request, context) => {
    const project = await getContainer().queries.getProject(
      { userId: actorOf(context).userId },
      context.params.projectId,
    );
    if (!project.projectAbsPath) throw new NotFoundError('project');
    await getContainer().workspace.writeMemoryFile(
      project.projectAbsPath,
      context.body.content.endsWith('\n') ? context.body.content : `${context.body.content}\n`,
    );
    return { ok: true };
  });
