import { ConflictError, NotFoundError, DomainError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import { err, ok } from 'neverthrow';
import type { CommandResult } from '@/shared/result';
import {
  validateSceneGeometry,
  validateSceneTitle,
  slugifySceneTitle,
  type SceneEntity,
} from '../domain/scene';
import type { FileWorkspace, ProjectRepository } from '@/modules/projects/application/ports';
import type { ScenePatch, SceneRepository } from './ports';
import type { TimelineService } from '@/modules/timeline/application/ports';

export type CreateSceneCommand = {
  projectId: string;
  title: string;
  description?: string | null;
  fps?: number;
  width?: number;
  height?: number;
  durationInFrames?: number;
};

export const createScene =
  (deps: {
    scenes: SceneRepository;
    projects: ProjectRepository;
    workspace: FileWorkspace;
    timeline: TimelineService;
  }) =>
  async (actor: Actor, cmd: CreateSceneCommand): Promise<CommandResult<SceneEntity>> => {
    try {
      const project = await deps.projects.findByIdForUser(actor, cmd.projectId);
      if (!project) return err(new NotFoundError('project'));

      const title = validateSceneTitle(cmd.title);
      const fps = cmd.fps ?? 30;
      const width = cmd.width ?? 1920;
      const height = cmd.height ?? 1080;
      const durationInFrames = cmd.durationInFrames ?? 300;
      validateSceneGeometry({ fps, width, height, durationInFrames });

      const existing = await deps.scenes.listByProjectForUser(actor, cmd.projectId);
      const position = existing.length === 0 ? 0 : Math.max(...existing.map((s) => s.position)) + 1;

      let slug = slugifySceneTitle(title);
      if (existing.some((s) => s.slug === slug)) {
        slug = `${slug}-${position}`.slice(0, 48);
      }

      const scene: Omit<SceneEntity, 'createdAt' | 'updatedAt'> & {
        createdAt: Date;
        updatedAt: Date;
      } = {
        id: crypto.randomUUID(),
        projectId: cmd.projectId,
        title,
        description: cmd.description?.trim() ? cmd.description.trim() : null,
        slug,
        position,
        fps,
        width,
        height,
        durationInFrames,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      // Scaffold the scene folder (a small Remotion project) and compile the
      // empty template, so a new scene immediately renders.
      await deps.workspace.scaffoldScene(project.projectAbsPath, scene);
      const created = await deps.scenes.create({
        projectId: scene.projectId,
        title: scene.title,
        description: scene.description,
        slug: scene.slug,
        position: scene.position,
        fps: scene.fps,
        width: scene.width,
        height: scene.height,
        durationInFrames: scene.durationInFrames,
      });
      await deps.timeline.ensureDefaultTracks(created.id);
      const compiled = await deps.timeline.compile(created.id);
      if (compiled.isErr()) return err(compiled.error);
      return ok(created);
    } catch (error) {
      return err(error as DomainError);
    }
  };

export type UpdateSceneCommand = { sceneId: string } & ScenePatch;

export const updateScene =
  (deps: { scenes: SceneRepository; workspace: FileWorkspace; timeline: TimelineService }) =>
  async (actor: Actor, cmd: UpdateSceneCommand): Promise<CommandResult<void>> => {
    try {
      const scene = await deps.scenes.findByIdForUser(actor, cmd.sceneId);
      if (!scene) return err(new NotFoundError('scene'));
      const patch: ScenePatch = {};
      if (cmd.title !== undefined) patch.title = validateSceneTitle(cmd.title);
      if (cmd.description !== undefined) {
        patch.description = cmd.description?.trim() ? cmd.description.trim() : null;
      }
      if (
        cmd.fps !== undefined ||
        cmd.width !== undefined ||
        cmd.height !== undefined ||
        cmd.durationInFrames !== undefined
      ) {
        validateSceneGeometry({
          fps: cmd.fps ?? scene.fps,
          width: cmd.width ?? scene.width,
          height: cmd.height ?? scene.height,
          durationInFrames: cmd.durationInFrames ?? scene.durationInFrames,
        });
        if (cmd.fps !== undefined) patch.fps = cmd.fps;
        if (cmd.width !== undefined) patch.width = cmd.width;
        if (cmd.height !== undefined) patch.height = cmd.height;
        if (cmd.durationInFrames !== undefined) patch.durationInFrames = cmd.durationInFrames;
      }
      if (cmd.position !== undefined && cmd.position >= 0) patch.position = cmd.position;
      await deps.scenes.update(actor, cmd.sceneId, patch);
      await deps.timeline.compile(cmd.sceneId);
      return ok();
    } catch (error) {
      return err(error as DomainError);
    }
  };

export type DeleteSceneCommand = { sceneId: string };

export const deleteScene =
  (deps: { scenes: SceneRepository; projects: ProjectRepository; workspace: FileWorkspace }) =>
  async (actor: Actor, cmd: DeleteSceneCommand): Promise<CommandResult<void>> => {
    const scene = await deps.scenes.findByIdForUser(actor, cmd.sceneId);
    if (!scene) return err(new NotFoundError('scene'));
    const project = await deps.projects.findByIdForUser(actor, scene.projectId);
    if (!project) return err(new NotFoundError('project'));
    // A scene reference must not leave a dangling import in another scene.
    const usages = await deps.scenes.usagesOfScene(actor, scene.projectId, scene.id);
    if (usages.length > 0) {
      return err(
        new ConflictError(
          `This scene is referenced by ${usages.length} timeline item${usages.length === 1 ? '' : 's'} and cannot be deleted.`,
        ),
      );
    }
    await deps.scenes.delete(actor, cmd.sceneId);
    await deps.workspace.deleteScene(project.projectAbsPath, scene);
    // The deleted scene must leave the project Root (its view is gone).
    const remaining = await deps.scenes.listByProjectForUser(actor, scene.projectId);
    await deps.workspace.writeProjectRoot(
      project.projectAbsPath,
      remaining.map((row) => ({
        id: row.id,
        slug: row.slug,
        durationInFrames: row.durationInFrames,
        fps: row.fps,
        width: row.width,
        height: row.height,
      })),
    );
    return ok();
  };
