import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import { job, jobEvent, type JobStatus } from '@/server/db/schema';
import type { Db } from '@/server/db/db';

export type JobEventData = { type: string } & Record<string, unknown>;

export interface JobEventRow {
  seq: number;
  jobId: string;
  data: JobEventData;
  createdAt: Date;
}

export interface ProjectJobEventRow extends JobEventRow {
  kind: string;
  payload: Record<string, unknown>;
}

export interface JobEventStore {
  append(jobId: string, data: JobEventData): Promise<void>;
  /** Events after `afterSeq`, ordered; used by SSE with Last-Event-ID. */
  readAfter(jobId: string, afterSeq: number): Promise<JobEventRow[]>;
  /** Events across a project, ordered by global sequence for one resumable SSE stream. */
  readProjectAfter(
    projectId: string,
    afterSeq: number,
    limit?: number,
  ): Promise<ProjectJobEventRow[]>;
  /** The newest event sequence of a project (0 when it has none). */
  latestSeq(projectId: string): Promise<number>;
  setStatus(jobId: string, status: JobStatus, error?: string): Promise<void>;
  /** Claims the job for a run: marks it `running` and counts one attempt. */
  startAttempt(jobId: string): Promise<number>;
  getStatus(jobId: string): Promise<JobStatus | undefined>;
  /** Current status and attempt count — polled by job event streams. */
  getState(jobId: string): Promise<{ status: JobStatus; attempts: number } | undefined>;
  isCancelled(jobId: string): Promise<boolean>;
}

export const createJobEventStore = (db: Db): JobEventStore => ({
  append: async (jobId, data) => {
    await db.insert(jobEvent).values({ jobId, data });
  },
  readAfter: async (jobId, afterSeq) => {
    const rows = await db
      .select()
      .from(jobEvent)
      .where(and(eq(jobEvent.jobId, jobId), gt(jobEvent.seq, afterSeq)))
      .orderBy(asc(jobEvent.seq));
    return rows.map((row) => ({
      seq: row.seq,
      jobId: row.jobId,
      data: row.data as JobEventData,
      createdAt: row.createdAt,
    }));
  },
  readProjectAfter: async (projectId, afterSeq, limit = 200) => {
    const rows = await db
      .select({
        seq: jobEvent.seq,
        jobId: jobEvent.jobId,
        data: jobEvent.data,
        createdAt: jobEvent.createdAt,
        kind: job.kind,
        payload: job.payload,
      })
      .from(jobEvent)
      .innerJoin(job, eq(jobEvent.jobId, job.id))
      .where(and(eq(job.projectId, projectId), gt(jobEvent.seq, afterSeq)))
      .orderBy(asc(jobEvent.seq))
      .limit(limit);
    return rows.map((row) => ({
      ...row,
      data: row.data as JobEventData,
      payload: (row.payload ?? {}) as Record<string, unknown>,
    }));
  },
  latestSeq: async (projectId) => {
    const rows = await db
      .select({ seq: sql<number>`max(${jobEvent.seq})` })
      .from(jobEvent)
      .innerJoin(job, eq(jobEvent.jobId, job.id))
      .where(eq(job.projectId, projectId))
      .all();
    return rows[0]?.seq ?? 0;
  },
  setStatus: async (jobId, status, error) => {
    await db
      .update(job)
      .set({ status, ...(error !== undefined ? { error } : {}) })
      .where(eq(job.id, jobId));
  },
  startAttempt: async (jobId) => {
    const rows = await db
      .update(job)
      .set({ status: 'running', attempts: sql`${job.attempts} + 1`, updatedAt: new Date() })
      .where(eq(job.id, jobId))
      .returning({ attempts: job.attempts });
    // The claim is best-effort for rows deleted mid-run; report a first attempt.
    return rows[0]?.attempts ?? 1;
  },
  getStatus: async (jobId) => {
    const row = await db.select({ status: job.status }).from(job).where(eq(job.id, jobId)).get();
    return row?.status;
  },
  getState: async (jobId) => {
    const row = await db
      .select({ status: job.status, attempts: job.attempts })
      .from(job)
      .where(eq(job.id, jobId))
      .get();
    if (!row) return undefined;
    return { status: row.status as JobStatus, attempts: row.attempts };
  },
  isCancelled: async (jobId) => {
    const status = await createJobEventStore(db).getStatus(jobId);
    return status === undefined || status === 'cancelled';
  },
});

export const listRecentJobs = async (db: Db, projectId: string, limit = 20) => {
  const rows = await db
    .select()
    .from(job)
    .where(eq(job.projectId, projectId))
    .orderBy(desc(job.createdAt))
    .limit(limit);
  return rows;
};
