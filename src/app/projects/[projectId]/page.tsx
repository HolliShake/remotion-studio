import { notFound } from 'next/navigation';
import { requireSession } from '@/server/session';
import { getContainer } from '@/server/container';
import { env } from '@/env';
import { signPreviewToken } from '@/server/signed-url';
import { StudioShell } from './studio-shell';

export default async function StudioPage({ params }: { params: Promise<{ projectId: string }> }) {
  const session = await requireSession();
  const { projectId } = await params;

  // The page itself loads through the owned query and calls notFound();
  // a layout or proxy.ts check is not enough.
  const project = await getContainer()
    .queries.getProject({ userId: session.userId }, projectId)
    .catch(() => null);
  if (!project) notFound();

  const scenes = await getContainer().queries.listScenes({ userId: session.userId }, projectId);

  return (
    <StudioShell
      project={{ id: project.id, name: project.name }}
      scenes={scenes}
      previewOrigin={env.PREVIEW_ORIGIN ?? `http://localhost:${env.PREVIEW_PORT}`}
      appOrigin={env.BETTER_AUTH_URL}
      previewToken={signPreviewToken(projectId)}
    />
  );
}
