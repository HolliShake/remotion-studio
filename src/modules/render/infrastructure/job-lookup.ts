import { and, desc, eq, getTableColumns } from 'drizzle-orm';
import type { Db } from '@/server/db/db';
import { job, project } from '@/server/db/schema';
import type { JobEntity, JobLookup } from '../application/queries';
import type { JobKind, JobStatus } from '@/server/db/schema';

const toEntity = (row: typeof job.$inferSelect): JobEntity => ({
  id: row.id,
  projectId: row.projectId,
  kind: row.kind as JobKind,
  status: row.status as JobStatus,
  payload: (row.payload ?? {}) as Record<string, unknown>,
  error: row.error,
  attempts: row.attempts,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export const createJobLookup = (db: Db): JobLookup => ({
  async findByIdForUser(actor, jobId) {
    const row = await db
      .select(getTableColumns(job))
      .from(job)
      .innerJoin(project, eq(job.projectId, project.id))
      .where(and(eq(job.id, jobId), eq(project.userId, actor.userId)))
      .get();
    return row ? toEntity(row) : undefined;
  },

  async listByProjectForUser(actor, projectId, limit = 20) {
    const rows = await db
      .select(getTableColumns(job))
      .from(job)
      .innerJoin(project, eq(job.projectId, project.id))
      .where(and(eq(job.projectId, projectId), eq(project.userId, actor.userId)))
      .orderBy(desc(job.createdAt))
      .limit(limit);
    return rows.map(toEntity);
  },
});
