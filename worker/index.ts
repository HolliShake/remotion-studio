// Load .env before anything that reads environment variables (tsx does not
// do this automatically, unlike the Next.js app).
import './env';
import { Runner } from 'liteque';
import { env } from '@/env';
import { createDatabase } from '@/server/db/db';
import { getLitequeQueue, type LitequePayload } from '@/server/jobs/queue';
import { logger } from '@/server/logger';
import { createContainer } from '@/server/container';
import { startPreviewServer } from '@/modules/render/infrastructure/preview-server';
import { project, scene } from '@/server/db/schema';
import { eq } from 'drizzle-orm';
import { createRunJob } from './runner';
import { ensureQueuedJobs, recoverJobs } from '@/server/jobs/recovery';

/**
 * The worker process: runs the liteque jobs (agent, audio, preview, render)
 * and serves the sandboxed preview origin. The Next.js app never does the
 * bundling — these are long jobs that must happen outside API routes.
 */

const bootstrap = async (): Promise<void> => {
  // The worker reuses the same composition root as the web app.
  const { db } = createDatabase(env.DATABASE_PATH);
  const container = createContainer(db);
  const runJob = createRunJob(container);

  // Warn about the dev-only auth secret before the process serves anything.
  if (
    env.NODE_ENV === 'production' &&
    env.BETTER_AUTH_SECRET === 'dev-only-secret-change-me-in-production-32chars'
  ) {
    logger.error(
      'BETTER_AUTH_SECRET is the development default — set a real secret before going live.',
    );
  }

  // Preview origin: serves sandboxed bundles and assets from a separate origin.
  void startPreviewServer(
    {
      resolveScene: async (sceneId) => {
        const row = await db
          .select({
            projectId: scene.projectId,
            projectAbsPath: project.projectAbsPath,
            slug: scene.slug,
          })
          .from(scene)
          .innerJoin(project, eq(scene.projectId, project.id))
          .where(eq(scene.id, sceneId))
          .get();
        return row ?? undefined;
      },
      resolveProject: async (projectId) => {
        const row = await db
          .select({ projectAbsPath: project.projectAbsPath })
          .from(project)
          .where(eq(project.id, projectId))
          .get();
        return row ?? undefined;
      },
    },
    env.PREVIEW_PORT,
  );

  const runner = new Runner<LitequePayload>(
    getLitequeQueue(),
    {
      run: runJob,
      onError: async ({ error }) => {
        logger.error({ error: error.message }, 'liteque job error');
      },
    },
    {
      concurrency: 1,
      pollIntervalMs: 750,
      timeoutSecs: env.JOB_TIMEOUT_SECS,
    },
  );

  // Boot recovery — must finish before the runner starts consuming, otherwise
  // a resumed job could be double-claimed. Poison pill + retry policy:
  // crashed `running` jobs continue (or get quarantined when they keep
  // crashing the worker), failed jobs get another attempt, and every pending
  // job is guaranteed a queue entry. See src/server/jobs/recovery.ts.
  const recoveryDeps = {
    db,
    appendEvent: (jobId: string, data: { type: string } & Record<string, unknown>) =>
      container.events.append(jobId, data),
    log: (message: string, data?: Record<string, unknown>) => logger.warn(data ?? {}, message),
  };
  const recoverySummary = await recoverJobs(recoveryDeps);

  // Pick up pending jobs whose queue entry was lost while the worker runs.
  setInterval(() => {
    void ensureQueuedJobs(recoveryDeps).catch((error: unknown) => {
      logger.error({ error }, 'pending job sweep failed');
    });
  }, 60_000).unref();

  logger.info(
    {
      ...recoverySummary,
      previewPort: env.PREVIEW_PORT,
    },
    'worker starting',
  );

  const runnerDone = runner.run().catch((error: unknown) => {
    logger.error({ error }, 'worker crashed');
    process.exit(1);
  });

  // Graceful shutdown: stop polling, let the in-flight job finish (it is
  // resumed by boot recovery if the process dies anyway), then exit. The
  // timeout guarantees we exit even if a job ignores the abort signal.
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('worker stopping');
    runner.stop();
    const forceExit = setTimeout(() => {
      logger.warn('worker stop timed out; exiting anyway');
      process.exit(0);
    }, 15_000);
    forceExit.unref();
    void runnerDone.finally(() => {
      clearTimeout(forceExit);
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
};

void bootstrap().catch((error: unknown) => {
  logger.error({ error }, 'worker boot failed');
  process.exit(1);
});
