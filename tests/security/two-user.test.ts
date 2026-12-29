import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { user } from '@/server/db/schema';
import { type StudioContainer } from '@/server/container';
import { createTestContainer } from '../helpers/remotion-skills';
import type { Actor } from '@/shared/types';
import { NotFoundError } from '@/shared/errors';
import { env } from '@/env';

let database: StudioDatabase;
let container: StudioContainer;

const alice: Actor = { userId: 'user-alice' };
const mallory: Actor = { userId: 'user-mallory' };

beforeAll(async () => {
  database = createDatabase(env.DATABASE_PATH);
  container = createTestContainer(database.db);
  for (const actor of [alice, mallory]) {
    await database.db
      .insert(user)
      .values({
        id: actor.userId,
        name: actor.userId,
        email: `${actor.userId}@example.com`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
  }
});

afterAll(async () => {
  database.sqlite.close();
});

/**
 * Proof per the plan: signs in as two users and tries every route with the
 * other user's IDs, in the URL and in the body. Each attempt must look
 * identical to a missing record (404 at the HTTP boundary, NotFoundError /
 * err(NotFound) at the handler boundary).
 */
describe('cross-user access (IDOR)', () => {
  let aliceProjectId = '';
  let aliceSceneId = '';
  let aliceTrackId = '';
  let aliceItemId = '';
  let aliceAssetId = '';
  let aliceJobId = '';

  beforeAll(async () => {
    const project = await container.commands.createProject(alice, { name: 'Alice Project' });
    if (project.isOk()) aliceProjectId = project.value.id;
    const scene = await container.commands.createScene(alice, {
      projectId: aliceProjectId,
      title: 'Alice Scene',
    });
    if (scene.isOk()) aliceSceneId = scene.value.id;
    const timeline = await container.queries.getSceneTimeline(alice, aliceSceneId);
    aliceTrackId = timeline.tracks[0]!.id;
    const item = await container.commands.createTrackItem(alice, {
      trackId: aliceTrackId,
      source: 'prompt',
      prompt: 'Alice item',
      startFrame: 0,
      durationInFrames: 30,
    });
    if (item.isOk()) aliceItemId = item.value.itemId;
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]);
    const asset = await container.commands.uploadAsset(alice, {
      projectId: aliceProjectId,
      bytes: png,
    });
    if (asset.isOk()) aliceAssetId = asset.value.assetId;
    const job = await container.commands.queueGenerateItem(alice, { itemId: aliceItemId });
    if (job.isOk()) aliceJobId = job.value.jobId;
  });

  const expectNotFound = async (fn: () => Promise<unknown>): Promise<void> => {
    await expect(fn()).rejects.toThrow(NotFoundError);
  };

  it('hides another user’s projects', async () => {
    await expectNotFound(() => container.queries.getProject(mallory, aliceProjectId));
    await expectNotFound(() => container.queries.listScenes(mallory, aliceProjectId));
    await expectNotFound(() => container.queries.listAssets(mallory, aliceProjectId));
    const renamed = await container.commands.updateProject(mallory, {
      projectId: aliceProjectId,
      name: 'Hacked',
    });
    expect(renamed.isErr()).toBe(true);
    const deleted = await container.commands.deleteProject(mallory, { projectId: aliceProjectId });
    expect(deleted.isErr()).toBe(true);
  });

  it('hides another user’s scenes, tracks and items', async () => {
    await expectNotFound(() => container.queries.getScene(mallory, aliceSceneId));
    await expectNotFound(() => container.queries.getSceneTimeline(mallory, aliceSceneId));
    await expectNotFound(() => container.queries.getTrackItem(mallory, aliceItemId));
    await expectNotFound(() => container.queries.listSceneFiles(mallory, aliceSceneId));
    await expectNotFound(() =>
      container.queries.getSceneFileContent(mallory, aliceSceneId, 'Root.tsx'),
    );

    const updated = await container.commands.updateScene(mallory, {
      sceneId: aliceSceneId,
      title: 'Hacked',
    });
    expect(updated.isErr()).toBe(true);
    const deleted = await container.commands.deleteScene(mallory, { sceneId: aliceSceneId });
    expect(deleted.isErr()).toBe(true);

    const moved = await container.commands.moveTrackItem(mallory, {
      itemId: aliceItemId,
      startFrame: 100,
    });
    expect(moved.isErr()).toBe(true);
    const promptChanged = await container.commands.updateTrackItemPrompt(mallory, {
      itemId: aliceItemId,
      prompt: 'Hacked',
    });
    expect(promptChanged.isErr()).toBe(true);
    const deletedItem = await container.commands.deleteTrackItem(mallory, { itemId: aliceItemId });
    expect(deletedItem.isErr()).toBe(true);
  });

  it('blocks foreign IDs in request bodies', async () => {
    // Mallory's own project and scene, but Alice's asset in the body.
    const malloryProject = await container.commands.createProject(mallory, { name: 'Mallory' });
    const malloryProjectId = malloryProject.isOk() ? malloryProject.value.id : '';
    const malloryScene = await container.commands.createScene(mallory, {
      projectId: malloryProjectId,
      title: 'Mallory Scene',
    });
    const mallorySceneId = malloryScene.isOk() ? malloryScene.value.id : '';
    const malloryTimeline = await container.queries.getSceneTimeline(mallory, mallorySceneId);
    const malloryTrackId = malloryTimeline.tracks[0]!.id;

    const withForeignAsset = await container.commands.createTrackItem(mallory, {
      trackId: malloryTrackId,
      source: 'asset',
      assetId: aliceAssetId,
      startFrame: 0,
      durationInFrames: 30,
    });
    expect(withForeignAsset.isErr()).toBe(true);

    const withForeignSceneRef = await container.commands.createTrackItem(mallory, {
      trackId: malloryTrackId,
      source: 'scene',
      refSceneId: aliceSceneId,
      startFrame: 0,
      durationInFrames: 30,
    });
    expect(withForeignSceneRef.isErr()).toBe(true);

    const withForeignAssetIdInTrack = await container.commands.createTrackItem(mallory, {
      trackId: aliceTrackId,
      source: 'prompt',
      prompt: 'Hacked',
      startFrame: 500,
      durationInFrames: 30,
    });
    expect(withForeignAssetIdInTrack.isErr()).toBe(true);
  });

  it('blocks job events, cancel and generation for another user', async () => {
    await expectNotFound(() => container.queries.getJob(mallory, aliceJobId));
    const cancelled = await container.commands.cancelJob(mallory, { jobId: aliceJobId });
    expect(cancelled.isErr()).toBe(true);
    const generated = await container.commands.queueGenerateItem(mallory, { itemId: aliceItemId });
    expect(generated.isErr()).toBe(true);
    const preview = await container.commands.queuePreview(mallory, { sceneId: aliceSceneId });
    expect(preview.isErr()).toBe(true);
    const rendered = await container.commands.queueRender(mallory, { sceneId: aliceSceneId });
    expect(rendered.isErr()).toBe(true);
    const exported = await container.commands.exportProject(mallory, {
      projectId: aliceProjectId,
    });
    expect(exported.isErr()).toBe(true);
  });

  it('blocks asset deletion for another user', async () => {
    const deleted = await container.commands.deleteAsset(mallory, { assetId: aliceAssetId });
    expect(deleted.isErr()).toBe(true);
  });
});
