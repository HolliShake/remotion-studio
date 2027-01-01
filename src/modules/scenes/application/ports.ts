import type { SceneEntity } from '../domain/scene';
import type { Actor } from '@/shared/types';

export interface CreateSceneInput {
  projectId: string;
  title: string;
  description: string | null;
  slug: string;
  position: number;
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
}

export interface ScenePatch {
  title?: string;
  description?: string | null;
  fps?: number;
  width?: number;
  height?: number;
  durationInFrames?: number;
  position?: number;
}

export interface SceneRepository {
  create(input: CreateSceneInput): Promise<SceneEntity>;
  findByIdForUser(actor: Actor, sceneId: string): Promise<SceneEntity | undefined>;
  findBySlugForUser(
    actor: Actor,
    projectId: string,
    slug: string,
  ): Promise<SceneEntity | undefined>;
  listByProjectForUser(actor: Actor, projectId: string): Promise<SceneEntity[]>;
  update(actor: Actor, sceneId: string, patch: ScenePatch): Promise<void>;
  delete(actor: Actor, sceneId: string): Promise<void>;
  /** sceneId → referenced scene ids, used for cycle checks. */
  referenceEdgesForUser(actor: Actor, projectId: string): Promise<Map<string, string[]>>;
  /** Items in the project that reference `refSceneId` (blocks deletion). */
  usagesOfScene(actor: Actor, projectId: string, refSceneId: string): Promise<string[]>;
}
