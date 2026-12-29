import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { getContainer } from '@/server/container';
import { getSession } from '@/server/session';
import { BadRequestError, NotFoundError, UnauthorizedError } from '@/shared/errors';
import type { Actor } from '@/shared/types';

/**
 * Resolves the download's actor: a browser session (the studio UI) or the
 * personal MCP token (an external agent fetching its render through
 * `get_render`'s download URL).
 */
const resolveActor = async (request: Request): Promise<Actor | null> => {
  const bearer = request.headers
    .get('authorization')
    ?.match(/^Bearer\s+(.+)$/i)?.[1]
    ?.trim();
  if (bearer) {
    const actor = await getContainer().aiSettings.resolveMcpActor(bearer);
    return actor ?? null;
  }
  const session = await getSession().catch(() => null);
  return session ? { userId: session.userId } : null;
};

/**
 * Streams a finished render (MP4) from the project's renders folder. The
 * output path comes from the job's own `render-done` event and is re-validated
 * to stay inside that project.
 */
export async function GET(request: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const actor = await resolveActor(request);
  if (!actor) throw new UnauthorizedError();

  const container = getContainer();
  const job = await container.queries.getJob(actor, jobId).catch(() => null);
  if (!job) throw new NotFoundError('job');
  if (job.status !== 'succeeded' || job.kind !== 'render') {
    throw new BadRequestError('This job has no finished render yet.');
  }

  const events = await container.events.readAfter(jobId, 0);
  const done = [...events].reverse().find((event) => event.data.type === 'render-done') as
    { data: { type: string; output?: unknown; fileName?: unknown } } | undefined;
  const output = typeof done?.data.output === 'string' ? done.data.output : null;
  if (!output) throw new NotFoundError('file');

  const project = await container.queries.getProject(actor, job.projectId);
  const rendersRoot = path.join(project.projectAbsPath, 'renders');
  const resolved = path.resolve(output);
  if (!resolved.startsWith(path.resolve(rendersRoot) + path.sep)) {
    throw new BadRequestError('The render file is not inside the project.');
  }
  const stat = await fsp.stat(resolved).catch(() => null);
  if (!stat?.isFile()) throw new NotFoundError('file');

  const stream = fs.createReadStream(resolved);
  return new Response(stream as unknown as ReadableStream, {
    headers: {
      'Content-Type': 'video/mp4',
      'Content-Length': String(stat.size),
      'Content-Disposition': `attachment; filename="${path.basename(resolved)}"`,
    },
  });
}
