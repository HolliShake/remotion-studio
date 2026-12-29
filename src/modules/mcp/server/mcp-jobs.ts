import type { Db } from '@/server/db/db';
import type { Actor } from '@/shared/types';
import type { StudioContainer } from '@/server/container';
import { NotFoundError } from '@/shared/errors';

export interface JobView {
  id: string;
  projectId: string;
  kind: string;
  status: string;
  payload: Record<string, unknown>;
  error: string | null;
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface JobEventView {
  seq: number;
  type: string;
  message?: string;
  error?: string;
  [key: string]: unknown;
}

/** The statuses after which a job never changes again. */
export const TERMINAL_JOB_STATUSES = new Set(['succeeded', 'failed', 'cancelled']);

/** Strings in job events are truncated to this length before they are returned. */
const MAX_EVENT_STRING = 2000;
const MAX_EVENTS = 120;

const truncate = (value: unknown): unknown => {
  if (typeof value === 'string')
    return value.length > MAX_EVENT_STRING ? `${value.slice(0, MAX_EVENT_STRING)}…` : value;
  if (Array.isArray(value)) return value.map(truncate);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, truncate(v)]));
  }
  return value;
};

export const toJobView = (
  job: Awaited<ReturnType<StudioContainer['queries']['getJob']>>,
): JobView => ({
  id: job.id,
  projectId: job.projectId,
  kind: job.kind,
  status: job.status,
  payload: job.payload ?? {},
  error: job.error ?? null,
  attempts: job.attempts,
  createdAt: job.createdAt,
  updatedAt: job.updatedAt,
});

export const toEventView = (event: {
  seq: number;
  data: Record<string, unknown> & { type: string };
}): JobEventView => {
  const { type, message, error, ...rest } = event.data as Record<string, unknown> & {
    type: string;
  };
  return {
    seq: event.seq,
    type,
    ...(typeof message === 'string' ? { message } : {}),
    ...(typeof error === 'string' ? { error } : {}),
    ...(truncate(rest) as Record<string, unknown>),
  };
};

/** The job plus its recent events, so a client can read errors and progress. */
export const jobWithEvents = async (
  container: StudioContainer,
  actor: Actor,
  jobId: string,
  afterSeq = 0,
): Promise<{ job: JobView; events: JobEventView[]; timedOut: false }> => {
  const job = await container.queries.getJob(actor, jobId);
  const events = await container.events.readAfter(jobId, afterSeq);
  return {
    job: toJobView(job),
    events: events.slice(-MAX_EVENTS).map(toEventView),
    timedOut: false,
  };
};

/**
 * Long-polls a job until it reaches a terminal status or the timeout
 * elapses. Returns the job and the events accumulated since `afterSeq`.
 */
export const waitForJob = async (
  deps: { container: StudioContainer; db: Db },
  actor: Actor,
  jobId: string,
  timeoutMs: number,
  pollMs: number,
  afterSeq = 0,
): Promise<{ job: JobView; events: JobEventView[]; timedOut: boolean }> => {
  const { container } = deps;
  const deadline = Date.now() + timeoutMs;
  const events: JobEventView[] = [];
  const seen = await container.events.readAfter(jobId, afterSeq);
  for (const event of seen) {
    events.push(toEventView(event));
    afterSeq = event.seq;
  }
  let job = await container.queries.getJob(actor, jobId);
  if (TERMINAL_JOB_STATUSES.has(job.status)) {
    return { job: toJobView(job), events: events.slice(-MAX_EVENTS), timedOut: false };
  }
  while (Date.now() < deadline) {
    const fresh = await container.events.readAfter(jobId, afterSeq);
    for (const event of fresh) {
      events.push(toEventView(event));
      afterSeq = event.seq;
    }
    job = await container.queries.getJob(actor, jobId);
    if (TERMINAL_JOB_STATUSES.has(job.status)) {
      return { job: toJobView(job), events: events.slice(-MAX_EVENTS), timedOut: false };
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return { job: toJobView(job), events: events.slice(-MAX_EVENTS), timedOut: true };
};

/** The newest render-done output path of a succeeded render job. */
export const renderOutputOf = async (
  container: StudioContainer,
  jobId: string,
): Promise<string | null> => {
  const events = await container.events.readAfter(jobId, 0);
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.data.type === 'render-done' && typeof event.data.output === 'string') {
      return event.data.output;
    }
  }
  return null;
};

export const requireProject = async (
  container: StudioContainer,
  actor: Actor,
  projectId: string,
) => {
  const project = await container.queries.getProject(actor, projectId);
  if (!project) throw new NotFoundError('project');
  return project;
};
