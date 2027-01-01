import { eq } from 'drizzle-orm';
import type { Db } from '@/server/db/db';
import { asset, project, scene, track, trackItem, trackItemAsset } from '@/server/db/schema';
import type { SceneContext, SceneContextLoader } from '../application/ports';

/**
 * Loads everything a generation job needs: the item, its scene and project,
 * neighboring items on the track, and the assets mentioned in the prompt.
 * Ownership is rechecked by the caller against the job's project.
 */
export const createSceneContextLoader = (db: Db): SceneContextLoader => ({
  async loadByItem(itemId) {
    const row = await db
      .select({
        item: trackItem,
        scene,
        trackType: track.type,
        projectAbsPath: project.projectAbsPath,
        projectId: project.id,
        userId: project.userId,
      })
      .from(trackItem)
      .innerJoin(track, eq(trackItem.trackId, track.id))
      .innerJoin(scene, eq(track.sceneId, scene.id))
      .innerJoin(project, eq(scene.projectId, project.id))
      .where(eq(trackItem.id, itemId))
      .get();
    if (!row) return undefined;

    const neighbors = await db
      .select()
      .from(trackItem)
      .where(eq(trackItem.trackId, row.item.trackId));
    const mentionRows = await db
      .select({ asset })
      .from(trackItemAsset)
      .innerJoin(asset, eq(trackItemAsset.assetId, asset.id))
      .where(eq(trackItemAsset.trackItemId, itemId));

    const itemAsset = row.item.assetId
      ? await db.select().from(asset).where(eq(asset.id, row.item.assetId)).get()
      : undefined;

    return {
      scene: {
        id: row.scene.id,
        projectId: row.scene.projectId,
        title: row.scene.title,
        description: row.scene.description,
        slug: row.scene.slug,
        position: row.scene.position,
        fps: row.scene.fps,
        width: row.scene.width,
        height: row.scene.height,
        durationInFrames: row.scene.durationInFrames,
        createdAt: row.scene.createdAt,
        updatedAt: row.scene.updatedAt,
      },
      item: {
        id: row.item.id,
        trackId: row.item.trackId,
        source: row.item.source,
        prompt: row.item.prompt,
        assetId: row.item.assetId,
        refSceneId: row.item.refSceneId,
        startFrame: row.item.startFrame,
        durationInFrames: row.item.durationInFrames,
        trimStartFrame: row.item.trimStartFrame,
        volume: row.item.volume,
        effects: row.item.effects,
        status: row.item.status,
      },
      projectAbsPath: row.projectAbsPath,
      projectId: row.projectId,
      userId: row.userId,
      trackType: row.trackType,
      effects: row.item.effects,
      neighbors: neighbors
        .filter((n) => n.id !== itemId)
        .map((n) => ({
          itemId: n.id,
          startFrame: n.startFrame,
          durationInFrames: n.durationInFrames,
          prompt: n.prompt,
          source: n.source,
        })),
      mentionedAssets: mentionRows.map(({ asset: row }) => ({
        id: row.id,
        name: row.relativePath.split('/').pop() ?? row.relativePath,
        kind: row.kind,
        durationMs: row.durationMs,
        relativePath: row.relativePath,
      })),
      itemAsset: itemAsset
        ? {
            name: itemAsset.relativePath.split('/').pop() ?? itemAsset.relativePath,
            kind: itemAsset.kind,
            durationMs: itemAsset.durationMs,
            relativePath: itemAsset.relativePath,
          }
        : null,
    };
  },
});
