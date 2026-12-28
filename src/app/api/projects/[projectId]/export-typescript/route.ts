import path from 'node:path';
import { getContainer } from '@/server/container';
import { getSession } from '@/server/session';
import { UnauthorizedError } from '@/shared/errors';
import {
  buildTypeScriptProjectZip,
  bufferToStream,
} from '@/modules/render/infrastructure/ts-project-exporter';

/**
 * Exports the project as a standalone TypeScript Remotion project (zip):
 * recompiles every scene's generated sources from the database, then streams
 * the archive as a download. No job needed — it is fast and read-only.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await params;
  const session = await getSession();
  if (!session) throw new UnauthorizedError();
  const actor = { userId: session.userId };

  const container = getContainer();
  const project = await container.queries.getProject(actor, projectId);
  const scenes = await container.queries.listScenes(actor, projectId);

  const exportResult = await buildTypeScriptProjectZip({
    projectAbsPath: project.projectAbsPath,
    projectName: project.name,
    scenes: scenes.map((scene) => ({
      sceneId: scene.id,
      slug: scene.slug,
      title: scene.title,
      fps: scene.fps,
      width: scene.width,
      height: scene.height,
      durationInFrames: scene.durationInFrames,
    })),
    // Recompile so the export always reflects the current timeline state.
    compileScene: (sceneId) =>
      container.timeline.compile(sceneId).then((result) => {
        if (result.isErr()) throw result.error;
      }),
  });

  return new Response(bufferToStream(exportResult.buffer), {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Length': String(exportResult.buffer.length),
      'Content-Disposition': `attachment; filename="${path.basename(exportResult.fileName)}"`,
    },
  });
}
