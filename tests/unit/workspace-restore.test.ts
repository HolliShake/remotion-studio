import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createFileWorkspace } from '@/modules/projects/infrastructure/file-workspace';
import type { SceneEntity } from '@/modules/scenes/domain/scene';

const fsRm = (target: string): Promise<void> => fs.rm(target, { recursive: true, force: true });

/**
 * The regression test for the "marked ready but preview shows only Ready"
 * bug: a failing generation used to run a project-wide `git reset --hard` +
 * `git clean`, which could wipe a sibling item's not-yet-committed (or even
 * committed) component. The rollback must be scoped to the failing item.
 */

const sceneEntity = (projectId: string): SceneEntity => ({
  id: `${projectId}-scene`,
  projectId,
  title: 'Scene',
  description: null,
  slug: 'scene',
  position: 0,
  fps: 30,
  width: 1920,
  height: 1080,
  durationInFrames: 300,
  createdAt: new Date(),
  updatedAt: new Date(),
});

const setup = async (key: string) => {
  const workspace = createFileWorkspace();
  const projectId = `ws-project-${key}`;
  const { projectAbsPath } = await workspace.scaffoldProject(`ws-user-${key}`, projectId);
  await workspace.scaffoldScene(projectAbsPath, sceneEntity(projectId));
  return { workspace, projectAbsPath };
};

describe('scoped item rollback (restoreItemSnapshot)', () => {
  it('rolls back only the failing item — a sibling component survives untouched', async () => {
    const { workspace, projectAbsPath } = await setup('siblings');

    // Both items generated successfully and were committed.
    await workspace.writeItemFile(
      projectAbsPath,
      'scene',
      'item-aaaa',
      'index.tsx',
      'export const a = 1;\n',
    );
    await workspace.writeItemFile(
      projectAbsPath,
      'scene',
      'item-bbbb',
      'index.tsx',
      'export const b = 2;\n',
    );
    await workspace.commitSnapshot(projectAbsPath, 'both items generated');

    // Item B is regenerated; the new attempt writes a broken file and fails.
    await workspace.writeItemFile(
      projectAbsPath,
      'scene',
      'item-bbbb',
      'index.tsx',
      'export const b = "broken attempt";\n',
    );
    await workspace.restoreItemSnapshot(projectAbsPath, 'scene', 'item-bbbb');

    // B is back to its last committed (good) state…
    expect(
      await workspace.readSceneFile(projectAbsPath, 'scene', 'items/item-bbbb/index.tsx'),
    ).toBe('export const b = 2;\n');
    // …and A — the sibling the old project-wide restore could destroy — is intact.
    expect(
      await workspace.readSceneFile(projectAbsPath, 'scene', 'items/item-aaaa/index.tsx'),
    ).toBe('export const a = 1;\n');
    expect(await workspace.itemEntryFileExists(projectAbsPath, 'scene', 'item-aaaa')).toBe(true);
  });

  it('removes an item folder that was never committed (first attempt failed)', async () => {
    const { workspace, projectAbsPath } = await setup('uncommitted');

    // Item A commits; item B is a failed first attempt, never committed.
    await workspace.writeItemFile(
      projectAbsPath,
      'scene',
      'item-cccc',
      'index.tsx',
      'export const c = 1;\n',
    );
    await workspace.commitSnapshot(projectAbsPath, 'item A generated');
    await workspace.writeItemFile(
      projectAbsPath,
      'scene',
      'item-dddd',
      'index.tsx',
      'export const d = "failed attempt";\n',
    );

    await workspace.restoreItemSnapshot(projectAbsPath, 'scene', 'item-dddd');

    expect(await workspace.itemEntryFileExists(projectAbsPath, 'scene', 'item-dddd')).toBe(false);
    expect(await workspace.itemEntryFileExists(projectAbsPath, 'scene', 'item-cccc')).toBe(true);
  });

  it('is a no-op when the item folder does not exist', async () => {
    const { workspace, projectAbsPath } = await setup('missing');
    await expect(
      workspace.restoreItemSnapshot(projectAbsPath, 'scene', 'item-never'),
    ).resolves.toBeUndefined();
  });
});

describe('scene source self-repair (ensureSceneSources)', () => {
  it('is a no-op when the scene sources exist', async () => {
    const { workspace, projectAbsPath } = await setup('intact');
    await expect(
      workspace.ensureSceneSources(projectAbsPath, sceneEntity('ws-project-intact')),
    ).resolves.toBe('intact');
  });

  it('restores a deleted scene folder from git — including committed item components', async () => {
    const { workspace, projectAbsPath } = await setup('git-restore');

    // A generated item component, committed by a successful generation.
    await workspace.writeItemFile(
      projectAbsPath,
      'scene',
      'item-eeee',
      'index.tsx',
      'export const e = 42;\n',
    );
    await workspace.commitSnapshot(projectAbsPath, 'item generated');

    // The whole scene folder disappears from disk.
    await fsRm(path.join(projectAbsPath, 'scenes', 'scene'));

    await expect(
      workspace.ensureSceneSources(projectAbsPath, sceneEntity('ws-project-git-restore')),
    ).resolves.toBe('restored');

    // The scaffold AND the item component are back.
    expect(await workspace.readSceneFile(projectAbsPath, 'scene', 'Root.tsx')).toBeDefined();
    expect(
      await workspace.readSceneFile(projectAbsPath, 'scene', 'items/item-eeee/index.tsx'),
    ).toBe('export const e = 42;\n');
  });

  it('scaffolds a never-committed scene from scratch when git has nothing', async () => {
    const { workspace, projectAbsPath } = await setup('scaffold');
    // Scene scaffolded but never committed: git cannot restore it.
    await fsRm(path.join(projectAbsPath, 'scenes', 'scene'));

    await expect(
      workspace.ensureSceneSources(projectAbsPath, sceneEntity('ws-project-scaffold')),
    ).resolves.toBe('restored');

    expect(await workspace.readSceneFile(projectAbsPath, 'scene', 'Root.tsx')).toBeDefined();
    expect(
      await workspace.readSceneFile(projectAbsPath, 'scene', 'timeline.generated.tsx'),
    ).toBeDefined();
    // A missing-src scene no longer crashes the compiler either.
    const timeline = await workspace.readGeneratedTimeline(projectAbsPath, 'scene');
    expect(timeline).toBeDefined();
  });
});
