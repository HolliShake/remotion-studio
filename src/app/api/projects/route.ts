import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const createProjectSchema = z.object({
  name: z.string().min(1),
  description: z.string().max(500).optional().nullable(),
  prompt: z.string().max(8000).optional().nullable(),
});

export const GET = apiRoute().handler(async (_request, context) => {
  const projects = await getContainer().queries.listProjects({ userId: actorOf(context).userId });
  return { projects };
});

export const POST = apiRoute()
  .body(createProjectSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.createProject(
      { userId: actorOf(context).userId },
      {
        name: context.body.name,
        description: context.body.description ?? null,
        prompt: context.body.prompt ?? null,
      },
    );
    if (result.isErr()) throw result.error;
    const project = result.value;
    return { project };
  });
