import { InvalidOperationError, NotFoundError, DomainError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import { err, ok } from 'neverthrow';
import type { CommandResult } from '@/shared/result';
import { TrackItem } from '@/modules/timeline/domain/track-item';
import type { TrackItemRepository } from '@/modules/timeline/application/ports';
import type { JobQueue } from '@/server/jobs/queue';

export type GenerateItemCommand = {
  itemId: string;
  /** `"mcp"` when an MCP client authored the component (`write_item_code`). */
  author?: string;
  /** Retrying with the same key must never queue a second job. */
  idempotencyKey?: string;
};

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
      const kind = loaded.trackType === 'audio' ? 'audio' : 'agent';
      const marked = TrackItem.from(loaded.item).markGenerating();
      await deps.items.save(marked.snapshot);
      const job = await deps.queue.enqueue({
        projectId: loaded.projectId,
        kind,
        payload: {
          itemId: loaded.item.id,
          sceneId: loaded.sceneId,
          ...(cmd.author ? { author: cmd.author } : {}),
          ...(cmd.idempotencyKey ? { idempotencyKey: cmd.idempotencyKey } : {}),
        },
      });
      return ok(job);
    } catch (error) {
      return err(error as DomainError);
    }
  };
