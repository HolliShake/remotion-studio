import fs from 'node:fs/promises';
import type { Actor } from '@/shared/types';
import { BadRequestError, NotFoundError } from '@/shared/errors';
import type { AssetDTO, AssetEntity } from '../domain/asset';
import type { AssetRepository, AssetStore } from './ports';
import type { ProjectRepository } from '@/modules/projects/application/ports';

export const listAssets =
  (deps: { assets: AssetRepository; projects: ProjectRepository }) =>
  async (actor: Actor, projectId: string): Promise<AssetDTO[]> => {
    // A foreign project must look identical to a missing one.
    const project = await deps.projects.findByIdForUser(actor, projectId);
    if (!project) throw new NotFoundError('project');
    const assets = await deps.assets.listByProjectForUser(actor, projectId);
    return assets.map(toAssetDTO).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  };

/**
 * Serves the raw bytes of an asset: images for timeline thumbnails and
 * audio for previewing uploaded or generated speech.
 */
export const getAssetContent =
  (deps: { assets: AssetRepository; projects: ProjectRepository; store: AssetStore }) =>
  async (actor: Actor, assetId: string): Promise<{ bytes: Uint8Array; mimeType: string }> => {
    const asset = await deps.assets.findByIdForUser(actor, assetId);
    if (!asset) throw new NotFoundError('asset');
    if (asset.kind !== 'image' && asset.kind !== 'audio') {
      throw new BadRequestError('Only image and audio assets have inline content.');
    }
    const project = await deps.projects.findByIdForUser(actor, asset.projectId);
    if (!project) throw new NotFoundError('project');
    const bytes = await fs.readFile(deps.store.absPath(project.projectAbsPath, asset.relativePath));
    return { bytes: new Uint8Array(bytes), mimeType: asset.mimeType };
  };

export const getAsset =
  (deps: { assets: AssetRepository }) =>
  async (actor: Actor, assetId: string): Promise<AssetDTO> => {
    const asset = await deps.assets.findByIdForUser(actor, assetId);
    if (!asset) throw new Error('asset not found');
    return toAssetDTO(asset);
  };

export const toAssetDTO = (asset: AssetEntity): AssetDTO => ({
  id: asset.id,
  projectId: asset.projectId,
  kind: asset.kind,
  origin: asset.origin,
  name: asset.relativePath.split('/').pop() ?? asset.relativePath,
  mimeType: asset.mimeType,
  durationMs: asset.durationMs,
  createdAt: asset.createdAt.toISOString(),
});
