import { eq } from 'drizzle-orm';
import { trackItem } from '@/server/db/schema';
import type { Db } from '@/server/db/db';
import { TrackItem } from '@/modules/timeline/domain/track-item';
import { saveItemStateUnscoped } from '@/modules/timeline/infrastructure/track-item-repository';

/**
 * Failsafe helpers: whatever error a job, the worker process or the model
 * run hits, every project, scene and item must end up in a terminal state —
 * nothing may hang in `generating` (or a job in `running`) forever.
 */

/** Marks a `generating` item as failed so the timeline never hangs. */
export const failGeneratingItem = async (db: Db, itemId: string): Promise<boolean> => {
  const row = await db.select().from(trackItem).where(eq(trackItem.id, itemId)).get();
  if (!row || row.status !== 'generating') return false;
  await saveItemStateUnscoped(db, TrackItem.from(row).markFailed().snapshot);
  return true;
};

export const itemIdOfJobPayload = (payload: unknown): string | null => {
  if (!payload || typeof payload !== 'object') return null;
  const itemId = (payload as Record<string, unknown>).itemId;
  return typeof itemId === 'string' ? itemId : null;
};

/**
 * Called when a job failed or was cancelled: if its item is still
 * `generating` (the handler crashed before it could mark it), bring the
 * item to the terminal `failed` state. Best-effort — never throws.
 */
export const releaseItemsOfFailedJob = async (
  deps: {
    db: Db;
    appendEvent: (jobId: string, data: { type: string } & Record<string, unknown>) => Promise<void>;
  },
  jobId: string,
  kind: string,
  payload: unknown,
  reason: string,
): Promise<void> => {
  try {
    if (kind !== 'agent' && kind !== 'audio') return;
    const itemId = itemIdOfJobPayload(payload);
    if (!itemId) return;
    const released = await failGeneratingItem(deps.db, itemId);
    if (released) {
      await deps.appendEvent(jobId, { type: 'item-failed', itemId, error: reason });
    }
  } catch {
    // The failsafe itself must never make the job runner crash.
  }
};

// Boot recovery (crashed `running` jobs, failed-job retries, pending-job
// re-ensuring and orphaned items) lives in recovery.ts — see recoverJobs.
