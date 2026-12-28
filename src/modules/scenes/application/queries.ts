import { BadRequestError, NotFoundError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import type { SceneEntity } from '../domain/scene';
import type { FileWorkspace, ProjectRepository } from '@/modules/projects/application/ports';
import type { SceneRepository } from './ports';
import type { TrackItemRepository } from '@/modules/timeline/application/ports';
import type { ItemStatus } from '@/modules/timeline/domain/track-item';

export type SceneDTO = {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  slug: string;
  position: number;
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
};

export const toSceneDTO = (scene: SceneEntity): SceneDTO => ({
  id: scene.id,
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

export const listScenes =
  (deps: { scenes: SceneRepository; projects: ProjectRepository }) =>
  async (actor: Actor, projectId: string): Promise<SceneDTO[]> => {
    const project = await deps.projects.findByIdForUser(actor, projectId);
    if (!project) throw new NotFoundError('project');
    const scenes = await deps.scenes.listByProjectForUser(actor, projectId);
    return scenes
      .slice()
      .sort((a, b) => a.position - b.position)
      .map(toSceneDTO);
  };

export const getScene =
  (deps: { scenes: SceneRepository }) =>
  async (actor: Actor, sceneId: string): Promise<SceneDTO> => {
    const scene = await deps.scenes.findByIdForUser(actor, sceneId);
    if (!scene) throw new NotFoundError('scene');
    return toSceneDTO(scene);
  };

/** Lists the scene's source files for the read-only code viewer. */
export const listSceneFiles =
  (deps: { scenes: SceneRepository; projects: ProjectRepository; workspace: FileWorkspace }) =>
  async (actor: Actor, sceneId: string): Promise<string[]> => {
    const { scene, projectAbsPath } = await loadSceneContext(deps, actor, sceneId);
    return deps.workspace.listSceneFiles(projectAbsPath, scene.slug);
  };

export const getSceneFileContent =
  (deps: { scenes: SceneRepository; projects: ProjectRepository; workspace: FileWorkspace }) =>
  async (actor: Actor, sceneId: string, relativePath: string): Promise<string> => {
    const { scene, projectAbsPath } = await loadSceneContext(deps, actor, sceneId);
    const content = await deps.workspace.readSceneFile(projectAbsPath, scene.slug, relativePath);
    if (content === undefined) throw new NotFoundError('file');
    return content;
  };

export type SceneFileContentState =
  { status: 'available'; content: string } | { status: ItemStatus; content: null };

export const getSceneFileContentState =
  (deps: {
    scenes: SceneRepository;
    projects: ProjectRepository;
    workspace: FileWorkspace;
    items: TrackItemRepository;
  }) =>
  async (actor: Actor, sceneId: string, relativePath: string): Promise<SceneFileContentState> => {
    const { scene, projectAbsPath } = await loadSceneContext(deps, actor, sceneId);
    const content = await deps.workspace.readSceneFile(projectAbsPath, scene.slug, relativePath);
    if (content !== undefined) return { status: 'available', content };

    const itemPath = /^items\/([^/]+)\/index\.tsx$/.exec(relativePath);
    if (itemPath?.[1]) {
      const item = await deps.items.findByIdForUser(actor, itemPath[1]);
      if (item?.sceneId === scene.id && item.item.source === 'prompt') {
        return { status: item.item.status, content: null };
      }
    }

    throw new NotFoundError('file');
  };

const loadSceneContext = async (
  deps: { scenes: SceneRepository; projects: ProjectRepository },
  actor: Actor,
  sceneId: string,
): Promise<{ scene: SceneEntity; projectAbsPath: string }> => {
  const scene = await deps.scenes.findByIdForUser(actor, sceneId);
  if (!scene) throw new NotFoundError('scene');
  const project = await deps.projects.findByIdForUser(actor, scene.projectId);
  if (!project) throw new NotFoundError('project');
  return { scene, projectAbsPath: project.projectAbsPath };
};

export const validateRelativeFilePath = (relativePath: string): string => {
  if (relativePath.length === 0) throw new BadRequestError('A file path is required.');
  if (relativePath.startsWith('/') || relativePath.includes('\\')) {
    throw new BadRequestError('The path must be relative to the scene folder.');
  }
  if (!/\.(ts|tsx|json)$/.test(relativePath)) {
    throw new BadRequestError('Only .ts, .tsx and .json files are returned.');
  }
  return relativePath;
};
