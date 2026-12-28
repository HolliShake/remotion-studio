import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { user } from '@/server/db/schema';
import { createContainer, type StudioContainer } from '@/server/container';
import { createFileWorkspace } from '@/modules/projects/infrastructure/file-workspace';
import { signPreviewToken, verifyPreviewToken } from '@/server/signed-url';
import type { Actor } from '@/shared/types';
import { ForbiddenError } from '@/shared/errors';
import { env } from '@/env';

let database: StudioDatabase;
let container: StudioContainer;
const actor: Actor = { userId: 'user-pathguard' };

let projectId = '';
let sceneSlug = '';
let projectAbsPath = '';
let itemId = '';

beforeAll(async () => {
  database = createDatabase(env.DATABASE_PATH);
  container = createContainer(database.db);
  await database.db
    .insert(user)
    .values({
      id: actor.userId,
      name: 'Path Guard',
      email: 'pathguard@example.com',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing();
  const project = await container.commands.createProject(actor, { name: 'Guards' });
  if (project.isOk()) {
    projectId = project.value.id;
    projectAbsPath = project.value.projectAbsPath;
  }
  const scene = await container.commands.createScene(actor, { projectId, title: 'Guards Scene' });
  if (scene.isErr()) throw scene.error;
  sceneSlug = scene.value.slug;
  const timeline = await container.queries.getSceneTimeline(actor, scene.value.id);
  const trackId = timeline.tracks[0]!.id;
  const item = await container.commands.createTrackItem(actor, {
    trackId,
    source: 'prompt',
    prompt: 'Guarded',
    startFrame: 0,
    durationInFrames: 30,
  });
  if (item.isOk()) itemId = item.value.itemId;
});

afterAll(async () => {
  database.sqlite.close();
});

describe('path traversal guards', () => {
  it('rejects reads outside the scene folder', async () => {
    await expect(
      container.workspace.readSceneFile(projectAbsPath, sceneSlug, '../Root.tsx'),
    ).rejects.toThrow(ForbiddenError);
    await expect(
      container.workspace.readSceneFile(projectAbsPath, sceneSlug, '/etc/passwd'),
    ).rejects.toThrow();
    await expect(
      container.workspace.readSceneFile(projectAbsPath, sceneSlug, 'items/../../package.json'),
    ).rejects.toThrow(ForbiddenError);
  });

  it('rejects writes outside the item folder', async () => {
    await expect(
      container.workspace.writeItemFile(projectAbsPath, sceneSlug, itemId, '../escape.ts', 'x'),
    ).rejects.toThrow(ForbiddenError);
    await expect(
      container.workspace.writeItemFile(projectAbsPath, sceneSlug, itemId, '../../evil.ts', 'x'),
    ).rejects.toThrow(ForbiddenError);
    // Absolute paths are rejected too.
    await expect(
      container.workspace.writeItemFile(projectAbsPath, sceneSlug, itemId, '/tmp/evil.ts', 'x'),
    ).rejects.toThrow(ForbiddenError);
  });

  it('allows directories with file-like extensions inside an item folder', async () => {
    await container.workspace.writeItemFile(projectAbsPath, sceneSlug, itemId, 'entry.ts', '');
    await expect(
      container.workspace.createItemDirectory(projectAbsPath, sceneSlug, itemId, 'assets.custom'),
    ).resolves.toBeUndefined();
  });

  it('rejects moves and deletes that escape the item folder', async () => {
    await expect(
      container.workspace.moveItemPath(projectAbsPath, sceneSlug, itemId, 'a.ts', '../b.ts'),
    ).rejects.toThrow(ForbiddenError);
    await expect(
      container.workspace.deleteItemPath(projectAbsPath, sceneSlug, itemId, '../a.ts'),
    ).rejects.toThrow(ForbiddenError);
  });

  it('only returns .ts, .tsx and .json files', async () => {
    await expect(
      container.workspace.readSceneFile(projectAbsPath, sceneSlug, 'package.json.malicious'),
    ).rejects.toThrow(ForbiddenError);
    // A file with a disallowed extension inside the scene is not readable.
    await container.workspace.writeItemFile(
      projectAbsPath,
      sceneSlug,
      itemId,
      'data.css',
      'body{}',
    );
    await expect(
      container.workspace.readSceneFile(projectAbsPath, sceneSlug, `items/${itemId}/data.css`),
    ).rejects.toThrow(ForbiddenError);
  });

  it('follows symlink escapes and rejects them', async () => {
    // Plant a symlink inside the scene src pointing outside the project.
    const outside = path.join(path.dirname(projectAbsPath), 'outside-secret.txt');
    await fs.writeFile(outside, 'secret', 'utf8');
    const sceneSrc = path.join(projectAbsPath, 'scenes', sceneSlug, 'src');
    await fs.symlink(outside, path.join(sceneSrc, 'leak.ts')).catch(() => undefined);
    await expect(
      container.workspace.readSceneFile(projectAbsPath, sceneSlug, 'leak.ts'),
    ).rejects.toThrow(ForbiddenError);
  });

  it('blocks unknown uploads and SVG by content inspection', async () => {
    // Not a real file type: content sniffing fails.
    const text = new TextEncoder().encode('this is not an image or audio file');
    const result = await container.commands.uploadAsset(actor, { projectId, bytes: text });
    expect(result.isErr()).toBe(true);

    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const svgResult = await container.commands.uploadAsset(actor, { projectId, bytes: svg });
    expect(svgResult.isErr()).toBe(true);
  });

  it('signs preview tokens bound to the project, expiring quickly', async () => {
    const token = signPreviewToken(projectId, -1000); // already expired
    expect(verifyPreviewToken(projectId, token)).toBe(false);
    const valid = signPreviewToken(projectId);
    expect(verifyPreviewToken(projectId, valid)).toBe(true);
    // Bound to the project: another project's token does not verify.
    expect(verifyPreviewToken('11111111-1111-1111-1111-111111111111', valid)).toBe(false);
  });

  it('guards the workspace-level scaffolding APIs', async () => {
    // Creating a workspace directly through the file API is guarded by the
    // command layer; the FileWorkspace itself validates folder ownership on delete.
    const workspace = createFileWorkspace();
    await expect(
      workspace.deleteProject('user-other', 'project-other', projectAbsPath),
    ).rejects.toThrow(ForbiddenError);
  });
});
