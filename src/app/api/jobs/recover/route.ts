import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

/**
 * Continues every failed job of the signed-in user's projects: each one is
 * requeued for another attempt (the worker retries automatically; the
 * attempt budget quarantines poison pills so they are reported, not retried).
 */
export const POST = apiRoute().handler(async (_request, context) => {
  const result = await getContainer().commands.recoverFailedJobs(actorOf(context));
  if (result.isErr()) throw result.error;
  const { jobs } = result.value;
  return {
    ok: true,
    recovered: jobs.filter((job) => job.outcome === 'requeued').length,
    quarantined: jobs.filter((job) => job.outcome === 'poison-pill').length,
    jobs,
  };
});
