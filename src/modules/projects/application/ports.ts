import type { ProjectEntity } from '../domain/project';
import type { SceneEntity } from '@/modules/scenes/domain/scene';
import type { Actor } from '@/shared/types';

export interface CreateProjectInput {
  id: string;
  userId: string;
  name: string;
  description: string | null;
  projectAbsPath: string;
  /** The project-level prompt one agent plans every scene from. */
  prompt?: string | null;
}

export interface ProjectPatch {
  /** The project-level prompt; null clears it. */
  prompt?: string | null;
  name?: string;
  description?: string | null;
}

export interface ProjectRepository {
  create(input: CreateProjectInput): Promise<ProjectEntity>;
  findByIdForUser(actor: Actor, projectId: string): Promise<ProjectEntity | undefined>;
  listByUser(userId: string): Promise<ProjectEntity[]>;
  update(actor: Actor, projectId: string, patch: ProjectPatch): Promise<void>;
  delete(actor: Actor, projectId: string): Promise<void>;
}

export interface ScaffoldedProject {
  projectAbsPath: string;
}

export interface ScaffoldedScene {
  slug: string;
}

export type RemotionSkillsInstaller = (projectAbsPath: string) => Promise<void>;

/** One scene registered as a composition (view) in the project Root. */
export interface ProjectSceneView {
  id: string;
  slug: string;
  durationInFrames: number;
  fps: number;
  width: number;
  height: number;
}

/**
 * Owns every interaction with the project folder on disk: scaffolding,
 * scene folders, git snapshots and deleting files. All implementations must
 * resolve paths with realpath and reject anything outside the project,
 * including symlinks.
 */
export interface FileWorkspace {
  scaffoldProject(userId: string, projectId: string): Promise<ScaffoldedProject>;
  deleteProject(userId: string, projectId: string, projectAbsPath: string): Promise<void>;
  scaffoldScene(projectAbsPath: string, scene: SceneEntity): Promise<ScaffoldedScene>;
  deleteScene(projectAbsPath: string, scene: SceneEntity): Promise<void>;
  /**
   * Rewrites the project-level `src/Root.tsx` — the Remotion root that
   * holds every scene of the project as a composition (view). Only scenes
   * whose timeline sources exist on disk are registered.
   */
  writeProjectRoot(projectAbsPath: string, scenes: readonly ProjectSceneView[]): Promise<void>;
  /** Reads the project's agent memory (memory.md at the project root). */
  readMemoryFile(projectAbsPath: string): Promise<string | null>;
  /** Writes the project's agent memory. */
  writeMemoryFile(projectAbsPath: string, content: string): Promise<void>;
  /** Loads the official Remotion markup skill, installing it if missing. */
  loadRemotionMarkupSkill(projectAbsPath: string): Promise<string>;
  /** Reads a Markdown file inside the project's installed agent skills. */
  readRemotionSkillFile(projectAbsPath: string, relativePath: string): Promise<string | undefined>;
  /** Reads the project's agent memory (memory.md at the project root). */
  readMemoryFile(projectAbsPath: string): Promise<string | null>;
  /** Writes the project's agent memory. */
  writeMemoryFile(projectAbsPath: string, content: string): Promise<void>;
  /** Lists files inside a scene's source folder (relative paths). */
  listSceneFiles(projectAbsPath: string, sceneSlug: string): Promise<string[]>;
  /** Reads one file; the path is guarded exactly like the agent tools. */
  readSceneFile(
    projectAbsPath: string,
    sceneSlug: string,
    relativePath: string,
  ): Promise<string | undefined>;
  searchSceneFiles(
    projectAbsPath: string,
    sceneSlug: string,
    pattern: string,
  ): Promise<{ path: string; line: number; text: string }[]>;
  /** Writes an item file, but only inside `src/items/<itemId>/`. */
  writeItemFile(
    projectAbsPath: string,
    sceneSlug: string,
    itemId: string,
    relativePath: string,
    content: string,
  ): Promise<void>;
  createItemDirectory(
    projectAbsPath: string,
    sceneSlug: string,
    itemId: string,
    relativePath: string,
  ): Promise<void>;
  moveItemPath(
    projectAbsPath: string,
    sceneSlug: string,
    itemId: string,
    fromRelative: string,
    toRelative: string,
  ): Promise<void>;
  deleteItemPath(
    projectAbsPath: string,
    sceneSlug: string,
    itemId: string,
    relativePath: string,
  ): Promise<void>;
  deleteItemFolder(projectAbsPath: string, sceneSlug: string, itemId: string): Promise<void>;
  /** Rewrites the app-owned generated files (timeline, Root, audio helper); the agent cannot edit them. */
  writeGeneratedSceneFile(
    projectAbsPath: string,
    sceneSlug: string,
    fileName: 'timeline.generated.tsx' | 'Root.tsx' | 'audio.ts',
    content: string,
  ): Promise<void>;
  /** Reads the generated timeline (returns undefined before the first compile). */
  readGeneratedTimeline(projectAbsPath: string, sceneSlug: string): Promise<string | undefined>;
  /** True when the item's entry file exists. */
  itemEntryFileExists(projectAbsPath: string, sceneSlug: string, itemId: string): Promise<boolean>;
  commitSnapshot(projectAbsPath: string, message: string): Promise<void>;
  restoreLastSnapshot(projectAbsPath: string): Promise<void>;
  /**
   * Rolls back ONE item's folder only: restores its last committed state
   * (when the item was generated successfully before) and removes leftover
   * uncommitted files. Unlike restoreLastSnapshot it never touches other
   * items' sources — a failing job must not wipe a sibling item's component.
   */
  restoreItemSnapshot(projectAbsPath: string, sceneSlug: string, itemId: string): Promise<void>;
  /**
   * Self-repair for a scene whose folder is missing on disk (deleted,
   * partially restored, crashed scaffold): restores it from the project's
   * git history first (which also brings back committed item components),
   * then re-scaffolds whatever is still missing. Returns 'restored' when it
   * had to repair, 'intact' when the sources were already there.
   */
  ensureSceneSources(projectAbsPath: string, scene: SceneEntity): Promise<'intact' | 'restored'>;
}
