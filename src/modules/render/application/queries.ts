import { NotFoundError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import type { JobKind, JobStatus } from '@/server/db/schema';

export interface JobEntity {
  id: string;
  projectId: string;
  kind: JobKind;
  status: JobStatus;
  payload: Record<string, unknown>;
  error: string | null;
  /** Claimed attempts so far; at the cap the job is a poison pill. */
  attempts: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Job → project → owner is checked through the project. */
export interface JobLookup {
  findByIdForUser(actor: Actor, jobId: string): Promise<JobEntity | undefined>;
  listByProjectForUser(actor: Actor, projectId: string, limit?: number): Promise<JobEntity[]>;
}

export type JobDTO = {
  id: string;
  projectId: string;
  kind: JobKind;
  status: JobStatus;
  /** What the job works on (itemId, sceneId, scope, author…). */
  payload: Record<string, unknown>;
  error: string | null;
  attempts: number;
  createdAt: string;
  updatedAt: string;
};

export const getJob =
  (deps: { jobs: JobLookup }) =>
  async (actor: Actor, jobId: string): Promise<JobDTO> => {
    const job = await deps.jobs.findByIdForUser(actor, jobId);
    if (!job) throw new NotFoundError('job');
    return toJobDTO(job);
  };

export const listJobs =
  (deps: { jobs: JobLookup }) =>
  async (actor: Actor, projectId: string, limit = 20): Promise<JobDTO[]> => {
    const jobs = await deps.jobs.listByProjectForUser(actor, projectId, limit);
    return jobs.map(toJobDTO);
  };

const toJobDTO = (job: JobEntity): JobDTO => ({
  id: job.id,
  projectId: job.projectId,
  kind: job.kind,
  status: job.status,
  payload: job.payload ?? {},
  error: job.error,
  attempts: job.attempts,
  createdAt: job.createdAt.toISOString(),
  updatedAt: job.updatedAt.toISOString(),
});
