import { eq, inArray } from 'drizzle-orm';
import { job, project, trackItem, type Job } from '@/server/db/schema';
import type { Db } from '@/server/db/db';
import { getLitequeQueue } from '@/server/jobs/queue';
import { attemptKey, maxJobAttempts } from '@/server/jobs/attempts';
import {
  failGeneratingItem,
  itemIdOfJobPayload,
  releaseItemsOfFailedJob,
} from '@/server/jobs/failsafe';

/**
 * Poison pill + recovery.
 *
 * Every job owns an attempt budget (`job.attempts`, capped by
 * `JOB_MAX_ATTEMPTS`). The worker counts one attempt each time it claims a
 * job. A job that keeps failing — or keeps crashing the worker — hits the cap
 * and is then *quarantined* as a poison pill: it stays `failed` forever and is
 * never re-enqueued, so one bad job can never block the queue. Everything
 * else keeps running: failed jobs are continued automatically (up to the
 * cap) and every pending job is guaranteed to reach the worker.
 *
 * Re-enqueues are deduplicated through liteque's idempotency keys:
 * `${jobId}#${attempt}` names the queue entry that will run as `attempt`.
 * Because a pending entry and its key survive restarts, recovering twice
 * never enqueues a job twice.
 */

export interface RecoveryDeps {
  db: Db;
  appendEvent: (jobId: string, data: { type: string } & Record<string, unknown>) => Promise<void>;
  log: (message: string, data?: Record<string, unknown>) => void;
}

export interface RecoverySummary {
  /** Crashed `running` jobs put back into the queue to continue. */
  resumed: number;
  /** Crashed `running` jobs quarantined as poison pills. */
  crashQuarantined: number;
  /** Previously `failed` jobs put back into the queue to continue. */
  retried: number;
  /** Already quarantined failed jobs that were skipped. */
  skipped: number;
  /** `queued` jobs whose liteque entry was missing and is now ensured. */
  ensured: number;
  /** Generating items with no live job left, released to `failed`. */
  releasedItems: number;
}

export const isPoisonPill = (attempts: number): boolean => attempts >= maxJobAttempts();

export const poisonPillMessage = (attempts: number): string =>
  `Poison pill: the job was tried ${attempts} time(s) and is quarantined so the ` +
  'worker can continue with everything else. Edit the prompt and generate again to start fresh.';

const enqueueForAttempt = async (jobId: string, attempt: number, delayMs = 0): Promise<boolean> => {
  const queued = await getLitequeQueue().enqueue(
    { jobId },
    {
      numRetries: 0,
      idempotencyKey: attemptKey(jobId, attempt),
      ...(delayMs > 0 ? { delayMs } : {}),
    },
  );
  return queued !== undefined;
};

/**
 * Puts a job back into the queue so it continues — unless it exhausted its
 * attempts, in which case it is quarantined as a poison pill. Accepts `running`
 * rows (the owning worker process died) next to `queued`/`failed` ones.
 * Returns 'requeued', 'poison-pill', or null when there was nothing to do.
 */
export const requeueJob = async (
  deps: RecoveryDeps,
  row: Pick<Job, 'id' | 'kind' | 'status' | 'payload' | 'attempts'>,
  reason: string,
  delayMs = 0,
): Promise<'requeued' | 'poison-pill' | null> => {
  if (row.status !== 'queued' && row.status !== 'failed' && row.status !== 'running') {
    return null;
  }

  if (isPoisonPill(row.attempts)) {
    await deps.db
      .update(job)
      .set({ status: 'failed', error: poisonPillMessage(row.attempts), updatedAt: new Date() })
      .where(eq(job.id, row.id));
    await deps.appendEvent(row.id, {
      type: 'poison-pill',
      attempts: row.attempts,
      error: poisonPillMessage(row.attempts),
    });
    await releaseItemsOfFailedJob(
      { db: deps.db, appendEvent: deps.appendEvent },
      row.id,
      row.kind,
      row.payload,
      poisonPillMessage(row.attempts),
    );
    return 'poison-pill';
  }

  const nextAttempt = row.attempts + 1;
  await deps.db
    .update(job)
    .set({ status: 'queued', error: null, updatedAt: new Date() })
    .where(eq(job.id, row.id));
  await deps.appendEvent(row.id, {
    type: 'requeued',
    attempt: nextAttempt,
    maxAttempts: maxJobAttempts(),
    reason,
  });
  await enqueueForAttempt(row.id, nextAttempt, delayMs);
  return 'requeued';
};

/**
 * A failed item job is obsolete once its clip is gone or a newer job was
 * queued for it: retrying would spend credit and could overwrite newer work.
 */
const isSuperseded = async (deps: RecoveryDeps, row: Job): Promise<boolean> => {
  const itemId = itemIdOfJobPayload(row.payload);
  if (!itemId) return false;
  const item = await deps.db
    .select({ id: trackItem.id })
    .from(trackItem)
    .where(eq(trackItem.id, itemId))
    .get();
  if (!item) return true;
  const siblings = await deps.db.select().from(job).where(eq(job.projectId, row.projectId)).all();
  return siblings.some(
    (other) => other.createdAt > row.createdAt && itemIdOfJobPayload(other.payload) === itemId,
  );
};

/**
 * Guarantees every `queued` row has a queue entry. Safe to call at any time
 * (idempotency keys dedupe), so the worker also runs it periodically: a job
 * whose enqueue was lost does not have to wait for a restart.
 */
export const ensureQueuedJobs = async (deps: RecoveryDeps): Promise<number> => {
  let ensured = 0;
  const queuedJobs = await deps.db.select().from(job).where(eq(job.status, 'queued')).all();
  for (const row of queuedJobs) {
    if (await enqueueForAttempt(row.id, row.attempts + 1)) {
      ensured += 1;
      deps.log('queued job re-ensured in the worker queue', { jobId: row.id, kind: row.kind });
    }
  }
  return ensured;
};

const releaseOrphanedGeneratingItems = async (deps: RecoveryDeps): Promise<number> => {
  const generatingItems = await deps.db
    .select()
    .from(trackItem)
    .where(eq(trackItem.status, 'generating'))
    .all();
  if (generatingItems.length === 0) return 0;

  const liveJobs = await deps.db
    .select({ id: job.id, payload: job.payload })
    .from(job)
    .where(inArray(job.status, ['queued', 'running']))
    .all();
  const liveItemIds = new Set(
    liveJobs
      .map((row) => itemIdOfJobPayload(row.payload))
      .filter((id): id is string => id !== null),
  );
  let released = 0;
  for (const item of generatingItems) {
    if (liveItemIds.has(item.id)) continue; // its job is still pending; let it run
    if (await failGeneratingItem(deps.db, item.id)) {
      released += 1;
      deps.log('released orphaned generating item as failed', { itemId: item.id });
    }
  }
  return released;
};

/**
 * Boot recovery — runs before the worker starts consuming, so there is no
 * race with in-flight jobs. Guarantees after a crash or a kill:
 *
 * 1. `running` rows belong to a dead process. Within the attempt budget
 *    they are resumed (put back into the queue and re-enqueued); past it
 *    they are quarantined as poison pills.
 * 2. `failed` rows within the attempt budget are retried — all failed jobs
 *    must continue. Quarantined (poison pill) rows are skipped.
 * 3. Every `queued` row has a queue entry — a lost or out-of-sync liteque
 *    database can never strand a pending job. Idempotency keys keep this
 *    safe to repeat on every boot.
 * 4. Items stuck in `generating` with no live job left are released.
 */
export const recoverJobs = async (deps: RecoveryDeps): Promise<RecoverySummary> => {
  const summary: RecoverySummary = {
    resumed: 0,
    crashQuarantined: 0,
    retried: 0,
    skipped: 0,
    ensured: 0,
    releasedItems: 0,
  };

  const runningJobs = await deps.db.select().from(job).where(eq(job.status, 'running')).all();
  for (const row of runningJobs) {
    const outcome = await requeueJob(
      deps,
      row,
      'The worker was interrupted before this job finished.',
    );
    if (outcome === 'requeued') {
      summary.resumed += 1;
      deps.log('interrupted job resumed', { jobId: row.id, kind: row.kind });
    } else if (outcome === 'poison-pill') {
      summary.crashQuarantined += 1;
      deps.log('interrupted job quarantined as poison pill', { jobId: row.id, kind: row.kind });
    }
  }

  const failedJobs = await deps.db.select().from(job).where(eq(job.status, 'failed')).all();
  for (const row of failedJobs) {
    if (isPoisonPill(row.attempts) || (await isSuperseded(deps, row))) {
      summary.skipped += 1;
      continue;
    }
    const outcome = await requeueJob(deps, row, row.error ?? 'The job failed earlier.');
    if (outcome === 'requeued') {
      summary.retried += 1;
      deps.log('failed job requeued for another attempt', { jobId: row.id, kind: row.kind });
    } else if (outcome === 'poison-pill') {
      summary.skipped += 1;
      deps.log('failed job quarantined as poison pill', { jobId: row.id, kind: row.kind });
    }
  }

  summary.ensured = await ensureQueuedJobs(deps);

  summary.releasedItems = await releaseOrphanedGeneratingItems(deps);
  return summary;
};

export interface UserRecoveryResult {
  jobId: string;
  outcome: 'requeued' | 'poison-pill';
}

/**
 * User-triggered recovery (API): every failed job in the actor's projects
 * continues — unless it is already quarantined as a poison pill.
 */
export const recoverFailedJobsForUser = async (
  deps: RecoveryDeps,
  userId: string,
): Promise<UserRecoveryResult[]> => {
  const rows = await deps.db
    .select({ job })
    .from(job)
    .innerJoin(project, eq(job.projectId, project.id))
    .where(eq(project.userId, userId))
    .all();
  const results: UserRecoveryResult[] = [];
  for (const { job: row } of rows) {
    if (row.status !== 'failed' || (await isSuperseded(deps, row))) continue;
    const outcome = await requeueJob(deps, row, row.error ?? 'Recovered by the user.');
    if (outcome) results.push({ jobId: row.id, outcome });
  }
  return results;
};
