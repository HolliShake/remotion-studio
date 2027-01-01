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

/**
 * The worker process: runs the liteque jobs (agent, audio, preview, render)
 * and serves the sandboxed preview origin. The Next.js app never does the
 * bundling — these are long jobs that must happen outside API routes.
 */

// The worker reuses the same composition root as the web app.
const { db } = createDatabase(env.DATABASE_PATH);
const container = createContainer(db);
const runJob = createRunJob(container);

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
    timeoutSecs: 30 * 60,
  },
);

logger.info({ previewPort: env.PREVIEW_PORT }, 'worker starting');
runner.run().catch((error: unknown) => {
  logger.error({ error }, 'worker crashed');
  process.exit(1);
});

const shutdown = (): void => {
  logger.info('worker stopping');
  runner.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
