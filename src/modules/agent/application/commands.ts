import { InvalidOperationError, NotFoundError, DomainError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import { err, ok } from 'neverthrow';
import type { CommandResult } from '@/shared/result';
import { TrackItem } from '@/modules/timeline/domain/track-item';
import type { TrackItemRepository } from '@/modules/timeline/application/ports';
import type { JobQueue } from '@/server/jobs/queue';

/**
 * Who wrote the item's component. `model` (the default) lets the owner's
 * agent runtime write it; `mcp` means an external MCP client supplied the
 * code (see `write_item_code`) and the job only verifies it.
 */
export type ItemCodeAuthor = 'model' | 'mcp';

export type GenerateItemCommand = { itemId: string; author?: ItemCodeAuthor };

/**
 * Queue a job and set the item to `generating`. Audio-track prompt items
 * queue an audio job, video-track prompt items an agent job.
 */
export const queueGenerateItem =
  (deps: { items: TrackItemRepository; queue: JobQueue }) =>
  async (actor: Actor, cmd: GenerateItemCommand): Promise<CommandResult<{ jobId: string }>> => {
    try {
      const loaded = await deps.items.findByIdForUser(actor, cmd.itemId);
      if (!loaded) return err(new NotFoundError('track item'));
      if (loaded.item.source !== 'prompt' || !loaded.item.prompt) {
        return err(new InvalidOperationError('Only prompt items can be generated.'));
      }
      if (loaded.item.status === 'generating') {
        return err(new InvalidOperationError('This item is already generating.'));
      }
      const author: ItemCodeAuthor = cmd.author ?? 'model';
      if (author === 'mcp' && loaded.trackType !== 'video') {
        return err(
          new InvalidOperationError(
            'Only video items take authored code; audio items are generated.',
          ),
        );
      }
      const kind = loaded.trackType === 'audio' ? 'audio' : 'agent';
      const marked = TrackItem.from(loaded.item).markGenerating();
      await deps.items.save(marked.snapshot);
      const job = await deps.queue.enqueue({
        projectId: loaded.projectId,
        kind,
        payload: {
          itemId: loaded.item.id,
          sceneId: loaded.sceneId,
          ...(kind === 'agent' && author === 'mcp' ? { author } : {}),
        },
      });
      return ok(job);
    } catch (error) {
      return err(error as DomainError);
    }
  };
