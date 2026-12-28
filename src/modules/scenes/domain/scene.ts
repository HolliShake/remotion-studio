import { BadRequestError } from '@/shared/errors';

export const SCENE_TITLE_MAX_LENGTH = 80;
export const SLUG_MAX_LENGTH = 48;
export const MIN_FPS = 12;
export const MAX_FPS = 240;
export const MIN_DURATION_FRAMES = 1;
export const MAX_DURATION_FRAMES = 60 * 60 * 60; // one hour at 60fps

export type SceneEntity = {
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
  createdAt: Date;
  updatedAt: Date;
};

export const validateSceneTitle = (title: string): string => {
  const trimmed = title.trim();
  if (trimmed.length === 0 || trimmed.length > SCENE_TITLE_MAX_LENGTH) {
    throw new BadRequestError(
      `The scene title must be between 1 and ${SCENE_TITLE_MAX_LENGTH} characters.`,
    );
  }
  return trimmed;
};

export const validateSceneGeometry = (input: {
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
}): void => {
  const { fps, width, height, durationInFrames } = input;
  if (!Number.isInteger(fps) || fps < MIN_FPS || fps > MAX_FPS) {
    throw new BadRequestError(`FPS must be an integer between ${MIN_FPS} and ${MAX_FPS}.`);
  }
  if (!Number.isInteger(width) || width < 16 || width > 7680) {
    throw new BadRequestError('Width must be between 16 and 7680 pixels.');
  }
  if (!Number.isInteger(height) || height < 16 || height > 4320) {
    throw new BadRequestError('Height must be between 16 and 4320 pixels.');
  }
  if (
    !Number.isInteger(durationInFrames) ||
    durationInFrames < MIN_DURATION_FRAMES ||
    durationInFrames > MAX_DURATION_FRAMES
  ) {
    throw new BadRequestError('Duration must be between 1 frame and one hour.');
  }
};

/** kebab-case folder name under scenes/, stable across title renames. */
export const slugifySceneTitle = (title: string): string => {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX_LENGTH);
  return slug.length > 0 ? slug : 'scene';
};

/**
 * A scene reference must stay in the same project and must not create a
 * cycle. `edges` maps sceneId → referenced scene ids that already exist.
 * Adding `from → to` creates a cycle when `to` can already reach `from`.
 */
export const wouldCreateCycle = (
  edges: ReadonlyMap<string, readonly string[]>,
  from: string,
  to: string,
): boolean => {
  if (from === to) return true;
  const visited = new Set<string>();
  const stack = [to];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === from) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    const next = edges.get(current);
    if (next) stack.push(...next);
  }
  return false;
};
