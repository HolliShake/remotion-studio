import { env } from '@/env';

/**
 * The attempt budget shared by the queue, the runner and recovery: how many
 * times a job may be claimed before it is quarantined as a poison pill.
 */
export const maxJobAttempts = (): number => env.JOB_MAX_ATTEMPTS;

/**
 * The liteque idempotency key of the queue entry that will run as `attempt`
 * (1-based). Because the key survives restarts inside the queue database,
 * re-enqueueing the same attempt is a no-op — a job can never be queued
 * twice for one attempt, no matter how often recovery runs.
 */
export const attemptKey = (jobId: string, attempt: number): string => `${jobId}#${attempt}`;
