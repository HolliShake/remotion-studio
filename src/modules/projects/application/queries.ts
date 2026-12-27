import { NotFoundError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import type { ProjectEntity } from '../domain/project';
import type { ProjectRepository } from './ports';

export type ProjectDTO = {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  sceneCount: number;
};

export const listProjects =
  (deps: {
    projects: ProjectRepository & { countScenes(userId: string): Promise<Map<string, number>> };
  }) =>
  async (actor: Actor): Promise<ProjectDTO[]> => {
    const [projects, sceneCounts] = await Promise.all([
      deps.projects.listByUser(actor.userId),
      deps.projects.countScenes(actor.userId),
    ]);
    return projects.map(toProjectDTO(sceneCounts));
  };

export const getProject =
  (deps: { projects: ProjectRepository }) =>
  async (actor: Actor, projectId: string): Promise<ProjectEntity> => {
    const project = await deps.projects.findByIdForUser(actor, projectId);
    if (!project) throw new NotFoundError('project');
    return project;
  };

const toProjectDTO =
  (sceneCounts: Map<string, number>) =>
  (project: ProjectEntity): ProjectDTO => ({
    id: project.id,
    name: project.name,
    description: project.description,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
    sceneCount: sceneCounts.get(project.id) ?? 0,
  });
