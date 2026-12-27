import { and, asc, eq, getTableColumns, inArray } from 'drizzle-orm';
import type { Db } from '@/server/db/db';
import {
  asset,
  project,
  scene,
  track,
  trackItem,
  trackItemAsset,
  type TrackItem,
} from '@/server/db/schema';
import type { Actor } from '@/shared/types';
import type { TrackItemState } from '../domain/track-item';
import type {
  CreateTrackItemInput,
  TrackItemWithContext,
  TrackItemRepository,
} from '../application/ports';
import type { AssetEntity } from '@/modules/assets/domain/asset';

const itemToState = (row: TrackItem): TrackItemState => ({
  id: row.id,
  trackId: row.trackId,
  source: row.source,
  prompt: row.prompt,
  assetId: row.assetId,
  refSceneId: row.refSceneId,
  startFrame: row.startFrame,
  durationInFrames: row.durationInFrames,
  trimStartFrame: row.trimStartFrame,
  volume: row.volume,
  effects: row.effects,
  status: row.status,
});

export const createTrackItemRepository = (
  db: Db,
): TrackItemRepository & {
  assetsForItems(actor: Actor, itemIds: string[]): Promise<Map<string, AssetEntity[]>>;
} => {
  const ownedScenes = (actor: Actor) => {
    const ownedProjects = db
      .select({ id: project.id })
      .from(project)
      .where(eq(project.userId, actor.userId));
    return db.select({ id: scene.id }).from(scene).where(inArray(scene.projectId, ownedProjects));
  };

  const itemContextSelect = {
    item: getTableColumns(trackItem),
    sceneId: scene.id,
    sceneTitle: scene.title,
    sceneSlug: scene.slug,
    sceneFps: scene.fps,
    projectId: project.id,
    projectAbsPath: project.projectAbsPath,
    trackType: track.type,
  };

  return {
    async insert(input: CreateTrackItemInput) {
      const row = await db.insert(trackItem).values(input).returning().get();
      if (!row) throw new Error('Failed to create the track item.');
      return itemToState(row);
    },

    async findByIdForUser(actor, itemId): Promise<TrackItemWithContext | undefined> {
      const row = await db
        .select(itemContextSelect)
        .from(trackItem)
        .innerJoin(track, eq(trackItem.trackId, track.id))
        .innerJoin(scene, eq(track.sceneId, scene.id))
        .innerJoin(project, eq(scene.projectId, project.id))
        .where(and(eq(trackItem.id, itemId), eq(project.userId, actor.userId)))
        .get();
      if (!row) return undefined;
      return {
        item: itemToState(row.item),
        sceneId: row.sceneId,
        sceneTitle: row.sceneTitle,
        sceneSlug: row.sceneSlug,
        projectId: row.projectId,
        projectAbsPath: row.projectAbsPath,
        trackType: row.trackType,
        fps: row.sceneFps,
      };
    },

    async listBySceneForUser(actor, sceneId) {
      const rows = await db
        .select(getTableColumns(trackItem))
        .from(trackItem)
        .innerJoin(track, eq(trackItem.trackId, track.id))
        .innerJoin(scene, eq(track.sceneId, scene.id))
        .innerJoin(project, eq(scene.projectId, project.id))
        .where(and(eq(scene.id, sceneId), eq(project.userId, actor.userId)))
        .orderBy(asc(trackItem.startFrame));
      return rows.map(itemToState);
    },

    async save(item: TrackItemState) {
      await db
        .update(trackItem)
        .set({
          startFrame: item.startFrame,
          durationInFrames: item.durationInFrames,
          trimStartFrame: item.trimStartFrame,
          volume: item.volume,
          status: item.status,
          prompt: item.prompt,
          assetId: item.assetId,
          effects: item.effects,
        })
        .where(eq(trackItem.id, item.id));
    },

    async delete(actor, itemId) {
      await db.delete(trackItem).where(
        and(
          eq(trackItem.id, itemId),
          inArray(
            trackItem.trackId,
            db
              .select({ id: track.id })
              .from(track)
              .where(inArray(track.sceneId, ownedScenes(actor))),
          ),
        ),
      );
    },

    async mentionedAssetIds(actor, itemId) {
      const rows = await db
        .select({ assetId: trackItemAsset.assetId })
        .from(trackItemAsset)
        .innerJoin(trackItem, eq(trackItemAsset.trackItemId, trackItem.id))
        .innerJoin(track, eq(trackItem.trackId, track.id))
        .innerJoin(scene, eq(track.sceneId, scene.id))
        .innerJoin(project, eq(scene.projectId, project.id))
        .where(and(eq(trackItemAsset.trackItemId, itemId), eq(project.userId, actor.userId)));
      return rows.map((row) => row.assetId);
    },

    /** Rewrites the mention join rows in the same transaction as the prompt save. */
    async setPromptAndMentions(itemId, prompt, assetIds) {
      // better-sqlite3 transactions are synchronous; .run() executes eagerly.
      db.transaction((tx) => {
        tx.update(trackItem).set({ prompt }).where(eq(trackItem.id, itemId)).run();
        tx.delete(trackItemAsset).where(eq(trackItemAsset.trackItemId, itemId)).run();
        if (assetIds.length > 0) {
          tx.insert(trackItemAsset)
            .values(assetIds.map((assetId) => ({ trackItemId: itemId, assetId })))
            .run();
        }
      });
    },

    async attachedAssets(actor, assetIds) {
      const ids = [...new Set(assetIds.filter((id): id is string => id != null && id !== ''))];
      if (ids.length === 0) return new Map();
      const ownedProjects = db
        .select({ id: project.id })
        .from(project)
        .where(eq(project.userId, actor.userId));
      const rows = await db
        .select(getTableColumns(asset))
        .from(asset)
        .where(and(inArray(asset.id, ids), inArray(asset.projectId, ownedProjects)));
      return new Map(rows.map((row) => [row.id, row]));
    },

    async assetsForItems(actor, itemIds) {
      if (itemIds.length === 0) return new Map();
      const rows = await db
        .select({ itemId: trackItemAsset.trackItemId, asset: getTableColumns(asset) })
        .from(trackItemAsset)
        .innerJoin(asset, eq(trackItemAsset.assetId, asset.id))
        .innerJoin(trackItem, eq(trackItemAsset.trackItemId, trackItem.id))
        .innerJoin(track, eq(trackItem.trackId, track.id))
        .innerJoin(scene, eq(track.sceneId, scene.id))
        .innerJoin(project, eq(scene.projectId, project.id))
        .where(and(inArray(trackItemAsset.trackItemId, itemIds), eq(project.userId, actor.userId)));
      const map = new Map<string, AssetEntity[]>();
      for (const row of rows) {
        const bucket = map.get(row.itemId) ?? [];
        bucket.push(row.asset);
        map.set(row.itemId, bucket);
      }
      return map;
    },
  };
};

/** Unscoped save used by the worker after rechecking ownership through the job. */
export const saveItemStateUnscoped = (db: Db, item: TrackItemState): Promise<void> =>
  db
    .update(trackItem)
    .set({
      startFrame: item.startFrame,
      durationInFrames: item.durationInFrames,
      trimStartFrame: item.trimStartFrame,
      volume: item.volume,
      status: item.status,
      prompt: item.prompt,
      assetId: item.assetId,
      effects: item.effects,
    })
    .where(eq(trackItem.id, item.id))
    .then(() => undefined);
