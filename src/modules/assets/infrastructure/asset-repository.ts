import { and, desc, eq, getTableColumns, inArray } from 'drizzle-orm';
import type { Db } from '@/server/db/db';
import {
  asset,
  project,
  scene,
  track,
  trackItem,
  trackItemAsset,
  type Asset,
} from '@/server/db/schema';
import type { Actor } from '@/shared/types';
import type { AssetEntity } from '../domain/asset';
import type { AssetRepository, CreateAssetInput } from '../application/ports';

const toEntity = (row: Asset): AssetEntity => ({
  id: row.id,
  projectId: row.projectId,
  kind: row.kind,
  origin: row.origin,
  relativePath: row.relativePath,
  mimeType: row.mimeType,
  durationMs: row.durationMs,
  waveform: row.waveform,
  createdAt: row.createdAt,
});

export const createAssetRepository = (db: Db): AssetRepository => ({
  async create(input: CreateAssetInput) {
    const row = await db.insert(asset).values(input).returning().get();
    if (!row) throw new Error('Failed to create the asset.');
    return toEntity(row);
  },

  async findByIdForUser(actor, assetId) {
    const row = await db
      .select(getTableColumns(asset))
      .from(asset)
      .innerJoin(project, eq(asset.projectId, project.id))
      .where(and(eq(asset.id, assetId), eq(project.userId, actor.userId)))
      .get();
    return row ? toEntity(row) : undefined;
  },

  async listByProjectForUser(actor, projectId) {
    const rows = await db
      .select(getTableColumns(asset))
      .from(asset)
      .innerJoin(project, eq(asset.projectId, project.id))
      .where(and(eq(asset.projectId, projectId), eq(project.userId, actor.userId)))
      .orderBy(desc(asset.createdAt));
    return rows.map(toEntity);
  },

  async findById(assetId) {
    const row = await db.select().from(asset).where(eq(asset.id, assetId)).get();
    return row ? toEntity(row) : undefined;
  },

  async findByIds(assetIds) {
    if (assetIds.length === 0) return [];
    const rows = await db.select().from(asset).where(inArray(asset.id, assetIds));
    return rows.map(toEntity);
  },

  async delete(assetId) {
    await db.delete(asset).where(eq(asset.id, assetId));
  },

  /** Items that mention this asset in a prompt or use it directly. */
  async usages(assetId) {
    const direct = await db
      .select({ itemId: trackItem.id, sceneTitle: scene.title })
      .from(trackItem)
      .innerJoin(track, eq(trackItem.trackId, track.id))
      .innerJoin(scene, eq(track.sceneId, scene.id))
      .where(eq(trackItem.assetId, assetId));
    const mentioned = await db
      .select({ itemId: trackItem.id, sceneTitle: scene.title })
      .from(trackItemAsset)
      .innerJoin(trackItem, eq(trackItemAsset.trackItemId, trackItem.id))
      .innerJoin(track, eq(trackItem.trackId, track.id))
      .innerJoin(scene, eq(track.sceneId, scene.id))
      .where(eq(trackItemAsset.assetId, assetId));
    return [...direct, ...mentioned];
  },
});
