import { requireSession } from '@/server/session';
import { getContainer } from '@/server/container';
import { ProjectsView } from '@/modules/projects/ui/projects-view';

export const metadata = { title: 'Projects · AI Remotion Studio' };

export default async function ProjectsPage() {
  const session = await requireSession();
  const projects = await getContainer().queries.listProjects({ userId: session.userId });
  return <ProjectsView userName={session.name} projects={projects} />;
}
