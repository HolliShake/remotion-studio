import { ConflictError, NotFoundError, PayloadTooLargeError, DomainError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import { err, ok } from 'neverthrow';
import type { CommandResult } from '@/shared/result';
import { kindForMime, extensionForMime } from '../domain/asset';
import type { AssetRepository, AssetStore, AssetInspector } from './ports';
import type { ProjectRepository } from '@/modules/projects/application/ports';

export type UploadAssetCommand = {
  projectId: string;
  bytes: Uint8Array;
};

/**
 * Checks size and actual file content, probes the duration, renames to a
 * generated ID and copies the file into `assets/`.
 */
export const uploadAsset =
  (deps: {
    assets: AssetRepository;
    projects: ProjectRepository;
    store: AssetStore;
    inspector: AssetInspector;
    maxUploadMb: number;
  }) =>
  async (actor: Actor, cmd: UploadAssetCommand): Promise<CommandResult<{ assetId: string }>> => {
    try {
      const project = await deps.projects.findByIdForUser(actor, cmd.projectId);
      if (!project) return err(new NotFoundError('project'));

      const maxBytes = deps.maxUploadMb * 1024 * 1024;
      if (cmd.bytes.byteLength === 0) return err(new NotFoundError('file'));
      if (cmd.bytes.byteLength > maxBytes) return err(new PayloadTooLargeError(deps.maxUploadMb));

      const { mimeType, durationMs, waveform } = await deps.inspector.inspect(cmd.bytes);
      const kind = kindForMime(mimeType);

      const assetId = crypto.randomUUID();
      const relativePath = await deps.store.save(
        project.projectAbsPath,
        assetId,
        cmd.bytes,
        extensionForMime(mimeType),
      );
      await deps.assets.create({
        id: assetId,
        projectId: project.id,
        kind,
        origin: 'upload',
        relativePath,
        mimeType,
        durationMs,
        waveform,
      });
      return ok({ assetId });
    } catch (error) {
      return err(error as DomainError);
    }
  };

export type DeleteAssetCommand = { assetId: string };

/**
 * Deleting a mentioned asset is blocked; the app lists the items that use it.
 */
export const deleteAsset =
  (deps: { assets: AssetRepository; projects: ProjectRepository; store: AssetStore }) =>
  async (actor: Actor, cmd: DeleteAssetCommand): Promise<CommandResult<void>> => {
    const asset = await deps.assets.findByIdForUser(actor, cmd.assetId);
    if (!asset) return err(new NotFoundError('asset'));
    const usages = await deps.assets.usages(asset.id);
    if (usages.length > 0) {
      return err(
        new ConflictError(
          `This asset is used by ${usages.length} item${usages.length === 1 ? '' : 's'} (${usages
            .map((u) => u.sceneTitle)
            .slice(0, 3)
            .join(', ')}${usages.length > 3 ? '…' : ''}) and cannot be deleted.`,
        ),
      );
    }
    const project = await deps.projects.findByIdForUser(actor, asset.projectId);
    if (!project) return err(new NotFoundError('project'));
    await deps.assets.delete(asset.id);
    await deps.store.delete(project.projectAbsPath, asset.relativePath);
    return ok();
  };
