import { and, eq, inArray } from 'drizzle-orm';
import { buildDBClient, SqliteQueue } from 'liteque';
import { NotFoundError } from '@/shared/errors';
import { env } from '@/env';
import { job, jobEvent, type JobKind, type JobStatus } from '@/server/db/schema';
import type { Db } from '@/server/db/db';
import { attemptKey } from '@/server/jobs/attempts';

export type { JobKind, JobStatus };

export interface EnqueueJobInput {
  projectId: string;
  kind: JobKind;
  payload: Record<string, unknown>;
}

export interface JobQueue {
  enqueue(input: EnqueueJobInput): Promise<{ jobId: string }>;
  cancel(jobId: string): Promise<void>;
  cancelForResources(
    projectId: string,
    resources?: {
      sceneIds?: readonly string[];
      itemIds?: readonly string[];
      cancelProjectScoped?: boolean;
    },
  ): Promise<void>;
}

/** What the worker receives from liteque: our job id. */
export type LitequePayload = { jobId: string };

let litequeQueue: SqliteQueue<LitequePayload> | undefined;

/**
 * liteque queues jobs in SQLite (no Redis needed) using its own connection.
 * It keeps a separate database file beside the app database because both
 * use Drizzle migration journals, which would otherwise conflict; the
 * `job` and `job_event` tables remain the status and progress record the
 * UI reads from the app database.
 */
export const getLitequeQueue = (): SqliteQueue<LitequePayload> => {
  if (!litequeQueue) {
    const litequeDb = buildDBClient(`${env.DATABASE_PATH}.queue.db`, {
      runMigrations: true,
      walEnabled: true,
    });
    litequeQueue = new SqliteQueue<LitequePayload>('studio-jobs', litequeDb, {
      defaultJobArgs: { numRetries: 0 },
      keepFailedJobs: true,
    });
  }
  return litequeQueue;
};

export const createJobQueue = (db: Db): JobQueue => ({
  enqueue: async (input) => {
    const jobId = crypto.randomUUID();
    await db.insert(job).values({
      id: jobId,
      projectId: input.projectId,
      kind: input.kind,
      payload: input.payload,
      status: 'queued',
    });
    await db.insert(jobEvent).values({
      jobId,
      data: { type: 'status', status: 'queued', kind: input.kind },
    });
    // The idempotency key names the first attempt; retries use #2, #3, …
    // so a job can never be enqueued twice for the same attempt.
    await getLitequeQueue().enqueue(
      { jobId },
      {
        numRetries: 0,
        idempotencyKey: attemptKey(jobId, 1),
      },
    );
    return { jobId };
  },

  cancel: async (jobId) => {
    const row = await db
      .select({ id: job.id, status: job.status })
      .from(job)
      .where(eq(job.id, jobId))
      .get();
    if (!row) throw new NotFoundError('job');
    if (row.status === 'queued' || row.status === 'running') {
      await db.update(job).set({ status: 'cancelled' }).where(eq(job.id, jobId));
      await db.insert(jobEvent).values({
        jobId,
        data: { type: 'status', status: 'cancelled' },
      });
      // The worker checks the job status between steps and stops cooperatively.
    }
  },

  cancelForResources: async (projectId, resources) => {
    const activeJobs = await db
      .select({ id: job.id, status: job.status, kind: job.kind, payload: job.payload })
      .from(job)
      .where(and(eq(job.projectId, projectId), inArray(job.status, ['queued', 'running'])));
    const sceneIds = new Set(resources?.sceneIds ?? []);
    const itemIds = new Set(resources?.itemIds ?? []);
    const matchingJobs = activeJobs.filter((row) => {
      const { payload } = row;
      if (!resources) return true;
      const jobPayload = payload as Record<string, unknown>;
      return (
        (typeof jobPayload.sceneId === 'string' && sceneIds.has(jobPayload.sceneId)) ||
        (typeof jobPayload.itemId === 'string' && itemIds.has(jobPayload.itemId)) ||
        (resources.cancelProjectScoped &&
          (jobPayload.scope === 'project' || row.kind === 'autopilot'))
      );
    });

    for (const row of matchingJobs) {
      if (row.status === 'queued') {
        await db.delete(job).where(and(eq(job.id, row.id), eq(job.status, 'queued')));
        continue;
      }
      const cancelled = await db
        .update(job)
        .set({ status: 'cancelled' })
        .where(and(eq(job.id, row.id), eq(job.status, 'running')))
        .returning({ id: job.id })
        .get();
      if (!cancelled) continue;
      await db.insert(jobEvent).values({
        jobId: row.id,
        data: { type: 'status', status: 'cancelled' },
      });
    }
  },
});

// Exposed for tests so each test file gets its own queue database.
export const resetLitequeQueueForTests = (): void => {
  litequeQueue = undefined;
};
