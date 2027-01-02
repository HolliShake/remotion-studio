import { NotFoundError, DomainError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import { err, ok } from 'neverthrow';
import type { CommandResult } from '@/shared/result';
import {
  validateProjectDescription,
  validateProjectName,
  validateProjectPrompt,
  type ProjectEntity,
} from '../domain/project';
import type { FileWorkspace, ProjectPatch, ProjectRepository } from './ports';
import type { JobQueue } from '@/server/jobs/queue';
import type { ProjectExportPresetId } from '@/modules/render/domain/project-export-presets';

export type CreateProjectCommand = {
  name: string;
  description?: string | null;
  prompt?: string | null;
};

export const createProject =
  (deps: { projects: ProjectRepository; workspace: FileWorkspace }) =>
  async (actor: Actor, cmd: CreateProjectCommand): Promise<CommandResult<ProjectEntity>> => {
    try {
      const name = validateProjectName(cmd.name);
      const description = validateProjectDescription(cmd.description);
      const prompt = validateProjectPrompt(cmd.prompt);
      // Scaffold the folder first: the server sets the project folder to
      // <WORKSPACE_ROOT>/<userId>/<projectId>; users never type a path.
      const projectId = crypto.randomUUID();
      const { projectAbsPath } = await deps.workspace.scaffoldProject(actor.userId, projectId);
      const project = await deps.projects.create({
        id: projectId,
        userId: actor.userId,
        name,
        description,
        prompt,
        projectAbsPath,
      });
      return ok(project);
    } catch (error) {
      return err(error as DomainError);
    }
  };

export type UpdateProjectCommand = {
  projectId: string;
  name?: string;
  description?: string | null;
  prompt?: string | null;
};

export const updateProject =
  (deps: { projects: ProjectRepository }) =>
  async (actor: Actor, cmd: UpdateProjectCommand): Promise<CommandResult<void>> => {
    try {
      const project = await deps.projects.findByIdForUser(actor, cmd.projectId);
      if (!project) return err(new NotFoundError('project'));
      const patch: ProjectPatch = {};
      if (cmd.name !== undefined) patch.name = validateProjectName(cmd.name);
      if (cmd.description !== undefined) {
        patch.description = validateProjectDescription(cmd.description);
      }
      if (cmd.prompt !== undefined) patch.prompt = validateProjectPrompt(cmd.prompt);
      if (Object.keys(patch).length > 0) {
        await deps.projects.update(actor, cmd.projectId, patch);
      }
      return ok();
    } catch (error) {
      return err(error as DomainError);
    }
  };

export type DeleteProjectCommand = { projectId: string };

export const deleteProject =
  (deps: { projects: ProjectRepository; workspace: FileWorkspace }) =>
  async (actor: Actor, cmd: DeleteProjectCommand): Promise<CommandResult<void>> => {
    const project = await deps.projects.findByIdForUser(actor, cmd.projectId);
    if (!project) return err(new NotFoundError('project'));
    await deps.projects.delete(actor, cmd.projectId);
    await deps.workspace.deleteProject(actor.userId, cmd.projectId, project.projectAbsPath);
    return ok();
  };

/** Queues a full-project export (all scenes in `position` order). */
export const exportProject =
  (deps: { projects: ProjectRepository; queue: JobQueue }) =>
  async (
    actor: Actor,
    cmd: { projectId: string; preset?: ProjectExportPresetId },
  ): Promise<CommandResult<{ jobId: string }>> => {
    const project = await deps.projects.findByIdForUser(actor, cmd.projectId);
    if (!project) return err(new NotFoundError('project'));
    const job = await deps.queue.enqueue({
      projectId: project.id,
      kind: 'render',
      payload: { scope: 'project', projectId: project.id, preset: cmd.preset ?? 'desktop' },
    });
    return ok({ jobId: job.jobId });
  };
