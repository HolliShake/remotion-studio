import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DequeuedJob } from 'liteque';
import { job, project, scene, type Job } from '@/server/db/schema';
import type { Db } from '@/server/db/db';
import type { LitequePayload } from '@/server/jobs/queue';
import { isJobCancelledError } from '@/server/jobs/cancelled';
import { logger } from '@/server/logger';
import type { StudioContainer } from '@/server/container';
import { createSceneContextLoader } from '@/modules/agent/infrastructure/scene-context-loader';
import { createTypeChecker } from '@/modules/agent/infrastructure/type-checker';
import {
  createStillRenderer,
  createVideoRenderer,
} from '@/modules/agent/infrastructure/remotion-renderers';
import { createAgentRuntimeFactory } from '@/modules/agent/infrastructure/runtime-factory';
import { runAgentGenerationJob } from '@/modules/agent/application/orchestrator';
import { runAudioGenerationJob } from '@/modules/agent/application/audio-job';
import { createPreviewBuilder } from '@/modules/render/infrastructure/preview-builder';
import { saveItemStateUnscoped } from '@/modules/timeline/infrastructure/track-item-repository';
import { createCopilotConnectionStore } from '@/modules/copilot/infrastructure/copilot-connection-store';
import { runProjectAutopilot } from '@/modules/autopilot/application/autopilot';
import { releaseItemsOfFailedJob } from '@/server/jobs/failsafe';
import { maxJobAttempts } from '@/server/jobs/attempts';
import { requeueJob } from '@/server/jobs/recovery';
import { createProjectRepository } from '@/modules/projects/infrastructure/project-repository';
import { createSceneRepository } from '@/modules/scenes/infrastructure/scene-repository';
import { createTrackRepository } from '@/modules/timeline/infrastructure/track-repository';
import { createTrackItemRepository } from '@/modules/timeline/infrastructure/track-item-repository';
import { decryptToken, encryptToken } from '@/modules/copilot/infrastructure/copilot-token-cipher';
import { inspectCopilotToken } from '@/modules/copilot/infrastructure/copilot-hub';
import { createProviderModelLister } from '@/modules/ai-settings/infrastructure/provider-model-lister';
import {
  DEFAULT_CHEAPEST_MODEL,
  isAutoCheapestModel,
  pickCheapestModel,
} from '@/modules/ai-settings/domain/model-cost';
import { createGithubAccountStore } from '@/modules/ai-settings/infrastructure/github-account-repository';
import { createProviderConfigStore } from '@/modules/ai-settings/infrastructure/ai-settings-repositories';
import { createTtsAudioGenerator } from '@/modules/assets/infrastructure/audio-generator';
import { createAssetRepository } from '@/modules/assets/infrastructure/asset-repository';
import {
  createAssetStore,
  createWaveformComputer,
} from '@/modules/assets/infrastructure/asset-store';

const PayloadSchema = z.object({ jobId: z.string() });

/**
 * Cost-aware model resolution for the 'auto (cheapest)' setting: resolves the
 * sentinel to the concrete model with the lowest credit/token consumption
 * available to the user. Both lookups are cached (TTL) so per-job resolution
 * stays cheap, and both fall back to the provider default when they fail —
 * an auto-selection problem must never fail the generation itself.
 */
const AUTO_MODEL_TTL_MS = 10 * 60 * 1000;
const copilotModelCache = new Map<
  string,
  { models: { id: string; multiplier: number | null }[]; at: number }
>();
const providerModelCache = new Map<string, { models: { id: string }[]; at: number }>();

const resolveAutoCopilotModel = async (token: string): Promise<string | null> => {
  const cached = copilotModelCache.get(token);
  if (cached && Date.now() - cached.at < AUTO_MODEL_TTL_MS) {
    return pickCheapestModel(cached.models)?.id ?? null;
  }
  try {
    const inspection = await inspectCopilotToken(token);
    const models = inspection.models.map((m) => ({ id: m.id, multiplier: m.multiplier }));
    copilotModelCache.set(token, { models, at: Date.now() });
    return pickCheapestModel(models)?.id ?? null;
  } catch {
    // Listing failed (expired token, network): let Copilot pick its default.
    return null;
  }
};

const resolveAutoProviderModel = async (provider: string, apiKey: string): Promise<string> => {
  const cacheKey = `${provider}:${apiKey.length}:${apiKey.slice(-6)}`;
  const cached = providerModelCache.get(cacheKey);
  if (cached && Date.now() - cached.at < AUTO_MODEL_TTL_MS) {
    return pickCheapestModel(cached.models)?.id ?? DEFAULT_CHEAPEST_MODEL[provider] ?? '';
  }
  try {
    const models = await createProviderModelLister().list(
      provider as 'anthropic' | 'openai' | 'deepseek' | 'gemini',
      apiKey,
    );
    providerModelCache.set(cacheKey, { models, at: Date.now() });
    return pickCheapestModel(models)?.id ?? DEFAULT_CHEAPEST_MODEL[provider] ?? '';
  } catch {
    return DEFAULT_CHEAPEST_MODEL[provider] ?? '';
  }
};

const loadJobRow = (db: Db, jobId: string): Promise<Job | undefined> =>
  db.select().from(job).where(eq(job.id, jobId)).get() as unknown as Promise<Job | undefined>;

/**
 * The worker's job dispatcher. It reuses the same handlers as the web app;
 * ownership is rechecked when the job runs, not only when queued.
 */
export const createRunJob = (container: StudioContainer) => {
  const db = container.db;

  const dispatch = async (
    row: Job,
    signal: AbortSignal,
    isCancelled: () => Promise<boolean>,
  ): Promise<void> => {
    const payload = (row.payload ?? {}) as Record<string, unknown>;
    const emit = (data: { type: string } & Record<string, unknown>) =>
      container.events.append(row.id, data);

    switch (row.kind) {
      case 'preview': {
        const sceneId = z.string().parse(payload.sceneId);
        const sceneRow = await db
          .select({ scene, projectAbsPath: project.projectAbsPath })
          .from(scene)
          .innerJoin(project, eq(scene.projectId, project.id))
          .where(eq(scene.id, sceneId))
          .get();
        if (!sceneRow) throw new Error('The scene no longer exists.');
        await emit({ type: 'build', message: 'Building the preview bundle.' });
        await createPreviewBuilder().build(
          {
            sceneId: sceneRow.scene.id,
            projectId: sceneRow.scene.projectId,
            projectAbsPath: sceneRow.projectAbsPath,
            slug: sceneRow.scene.slug,
            fps: sceneRow.scene.fps,
            width: sceneRow.scene.width,
            height: sceneRow.scene.height,
            durationInFrames: sceneRow.scene.durationInFrames,
          },
          async (message) => emit({ type: 'build-progress', message }),
        );
        await emit({
          type: 'build-complete',
          message: `Preview bundle ready · ${sceneRow.scene.title}`,
        });
        return;
      }

      case 'render': {
        const scope = z.enum(['scene', 'project']).parse(payload.scope);
        const renderer = createVideoRenderer();
        const emitProgress = (value: number) => {
          void emit({ type: 'render-progress', value: Math.round(value * 100) });
        };

        if (scope === 'scene') {
          const sceneId = z.string().parse(payload.sceneId);
          const sceneRow = await loadSceneWithProject(db, sceneId);
          if (!sceneRow) throw new Error('The scene no longer exists.');
          await emit({
            type: 'render-start',
            message: `Rendering scene "${sceneRow.scene.title}".`,
          });
          const output = await renderer.renderScene({
            projectAbsPath: sceneRow.projectAbsPath,
            scene: toSceneInput(sceneRow.scene, sceneRow.projectAbsPath),
            onProgress: emitProgress,
          });
          await emit({ type: 'render-done', output, fileName: pathBaseName(output) });
          return;
        }

        const projectId = z.string().parse(payload.projectId);
        const projectRow = await db.select().from(project).where(eq(project.id, projectId)).get();
        if (!projectRow) throw new Error('The project no longer exists.');
        const scenes = (
          await db.select().from(scene).where(eq(scene.projectId, projectId)).all()
        ).sort((a, b) => a.position - b.position);
        await emit({ type: 'render-start', message: `Exporting ${scenes.length} scenes.` });
        const output = await renderer.renderProject({
          projectAbsPath: projectRow.projectAbsPath,
          scenes: scenes.map((sceneRow) => toSceneInput(sceneRow, projectRow.projectAbsPath)),
          onProgress: emitProgress,
        });
        await emit({ type: 'render-done', output, fileName: pathBaseName(output) });
        return;
      }

      case 'agent': {
        const itemId = z.string().parse(payload.itemId);
        // Login-method policy: Copilot only for GitHub-login users (their
        // OAuth token synced at sign-in); custom provider keys for the rest.
        const copilotStore = createCopilotConnectionStore(db);
        const githubStore = createGithubAccountStore(db);
        const providerStore = createProviderConfigStore(db, {
          encrypt: encryptToken,
          decrypt: decryptToken,
        });
        const resolveCopilot = async (
          userId: string,
        ): Promise<{ token: string; model: string | null } | null> => {
          const githubAccount = await githubStore.findByUser(userId);
          if (!githubAccount) return null; // credential users never use Copilot
          const row = await copilotStore.findByUser(userId);
          if (!row) return null;
          // 'auto (cheapest)' resolves to the subscription's cheapest model.
          const model = isAutoCheapestModel(row.modelId)
            ? await resolveAutoCopilotModel(row.decryptToken())
            : row.modelId;
          return { token: row.decryptToken(), model };
        };
        const resolveProvider = async (userId: string) => {
          const row = await providerStore.findByUser(userId);
          if (!row) return null;
          const apiKey = row.decryptKey();
          const model = isAutoCheapestModel(row.model)
            ? await resolveAutoProviderModel(row.provider, apiKey)
            : row.model;
          return { provider: row.provider, apiKey, model: model ?? row.model ?? '' };
        };
        await runAgentGenerationJob({
          contextLoader: createSceneContextLoader(db),
          workspace: container.workspace,
          typeChecker: createTypeChecker(),
          stillRenderer: createStillRenderer(),
          timeline: container.timeline,
          saveItemState: (item) => saveItemStateUnscoped(db, item),
          createAgentRuntime: createAgentRuntimeFactory({ resolveCopilot, resolveProvider }),
        })({
          jobId: row.id,
          itemId,
          projectId: row.projectId,
          signal,
          isCancelled,
          emit,
        });
        return;
      }

      case 'autopilot': {
        // One agent plans every scene from the project prompt, then items
        // and their generation jobs are created deterministically.
        // The job table stores the project, not the owner; look the owner up.
        const owner = await db
          .select({ userId: project.userId })
          .from(project)
          .where(eq(project.id, row.projectId))
          .get();
        if (!owner) throw new Error('The project no longer exists.');
        const actor = { userId: owner.userId };
        const autopilot = runProjectAutopilot({
          projects: createProjectRepository(db),
          scenes: createSceneRepository(db),
          tracks: createTrackRepository(db),
          items: createTrackItemRepository(db),
          workspace: container.workspace,
          queue: container.queue,
          createScene: container.commands.createScene,
          updateScene: container.commands.updateScene,
          createTrackItem: container.commands.createTrackItem,
          deleteTrackItem: container.commands.deleteTrackItem,
          resolveRuntime: async (userId: string) => {
            const copilotStore = createCopilotConnectionStore(db);
            const githubStore = createGithubAccountStore(db);
            const providerStore = createProviderConfigStore(db, {
              encrypt: encryptToken,
              decrypt: decryptToken,
            });
            const resolveCopilot = async () => {
              const githubAccount = await githubStore.findByUser(userId);
              if (!githubAccount) return null;
              const conn = await copilotStore.findByUser(userId);
              if (!conn) return null;
              const token = conn.decryptToken();
              const model = isAutoCheapestModel(conn.modelId)
                ? await resolveAutoCopilotModel(token)
                : conn.modelId;
              return { token, model };
            };
            const factory = createAgentRuntimeFactory({
              resolveCopilot,
              resolveProvider: async () => {
                const row = await providerStore.findByUser(userId);
                if (!row) return null;
                const apiKey = row.decryptKey();
                const model = isAutoCheapestModel(row.model)
                  ? await resolveAutoProviderModel(row.provider, apiKey)
                  : row.model;
                return { provider: row.provider, apiKey, model: model ?? row.model ?? '' };
              },
            });
            return factory(userId);
          },
        });
        const result = await autopilot.execute(actor, row.projectId, emit, signal);
        if (result.isErr()) throw result.error;
        return;
      }

      case 'audio': {
        const itemId = z.string().parse(payload.itemId);
        await runAudioGenerationJob({
          contextLoader: createSceneContextLoader(db),
          audioGenerator: createTtsAudioGenerator(),
          waveform: createWaveformComputer(),
          assets: createAssetRepository(db),
          store: createAssetStore(),
          timeline: container.timeline,
          workspace: container.workspace,
          saveItemState: (item) => saveItemStateUnscoped(db, item),
        })({
          jobId: row.id,
          itemId,
          projectId: row.projectId,
          signal,
          isCancelled,
          emit,
        });
        return;
      }
    }
  };

  return async (dequeued: DequeuedJob<LitequePayload>): Promise<void> => {
    const parsed = PayloadSchema.safeParse(dequeued.data);
    if (!parsed.success) {
      logger.error({ data: dequeued.data }, 'job with invalid payload');
      const badJobId = (dequeued.data as { jobId?: unknown } | undefined)?.jobId;
      if (typeof badJobId === 'string') {
        await container.events.setStatus(badJobId, 'failed', 'The job payload was invalid.');
      }
      return;
    }
    const row = await loadJobRow(db, parsed.data.jobId);
    if (!row) {
      logger.warn({ jobId: parsed.data.jobId }, 'job row missing; skipping');
      return;
    }
    if (row.status !== 'queued') {
      // Cancelled before it ran, already finished, or a duplicate queue entry
      // (recovery re-ensures entries idempotently): its item would hang in
      // `generating` forever, so release it.
      if (row.status === 'cancelled') {
        await releaseItemsOfFailedJob(
          { db, appendEvent: (jobId, data) => container.events.append(jobId, data) },
          row.id,
          row.kind,
          row.payload,
          'The job was cancelled before it ran.',
        );
      }
      logger.debug({ jobId: row.id, status: row.status }, 'skipping job entry; not queued');
      return;
    }

    const emit = (data: { type: string } & Record<string, unknown>) =>
      container.events.append(row.id, data);

    const attempt = await container.events.startAttempt(row.id);
    await emit({ type: 'status', status: 'running', attempt, maxAttempts: maxJobAttempts() });

    const cancelController = new AbortController();
    const cancelTimer = setInterval(() => {
      void container.events.isCancelled(row.id).then((cancelled) => {
        if (cancelled) cancelController.abort();
      });
    }, 1500);
    const signal = AbortSignal.any([dequeued.abortSignal, cancelController.signal]);
    const isCancelled = () => container.events.isCancelled(row.id);

    try {
      await dispatch(row, signal, isCancelled);
      clearInterval(cancelTimer);
      if (signal.aborted && (await isCancelled())) {
        await container.events.setStatus(row.id, 'cancelled');
        await emit({ type: 'status', status: 'cancelled' });
        return;
      }
      await container.events.setStatus(row.id, 'succeeded');
      await emit({ type: 'status', status: 'succeeded' });
    } catch (error) {
      clearInterval(cancelTimer);
      if (isJobCancelledError(error) || signal.aborted) {
        await container.events.setStatus(row.id, 'cancelled');
        await emit({ type: 'status', status: 'cancelled' });
        await releaseItemsOfFailedJob(
          { db, appendEvent: (jobId, data) => container.events.append(jobId, data) },
          row.id,
          row.kind,
          row.payload,
          'The job was cancelled while it was running.',
        );
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      logger.error({ jobId: row.id, error: message, attempt }, 'job failed');
      await container.events.setStatus(row.id, 'failed', message);
      await emit({ type: 'status', status: 'failed', error: message, attempt });
      // Failsafe: whatever crashed, the item must not hang in `generating`.
      await releaseItemsOfFailedJob(
        { db, appendEvent: (jobId, data) => container.events.append(jobId, data) },
        row.id,
        row.kind,
        row.payload,
        message,
      );
      // Failed jobs continue — a short delay, then one more attempt. Jobs
      // that keep failing are quarantined as poison pills by the attempt cap
      // (see recovery.ts), so one bad job can never block the queue.
      const outcome = await requeueJob(
        {
          db,
          appendEvent: (jobId, data) => container.events.append(jobId, data),
          log: (message2, data) => logger.warn(data ?? {}, message2),
        },
        { ...row, attempts: attempt },
        message,
        2000,
      );
      if (outcome === 'poison-pill') {
        logger.warn({ jobId: row.id, attempts: attempt }, 'job quarantined as poison pill');
      } else if (outcome === 'requeued') {
        logger.info({ jobId: row.id, attempts: attempt }, 'job requeued for another attempt');
      }
    }
  };
};

const loadSceneWithProject = async (
  db: Db,
  sceneId: string,
): Promise<{ scene: typeof scene.$inferSelect; projectAbsPath: string } | undefined> => {
  const row = await db
    .select({ scene, projectAbsPath: project.projectAbsPath })
    .from(scene)
    .innerJoin(project, eq(scene.projectId, project.id))
    .where(eq(scene.id, sceneId))
    .get();
  return row ?? undefined;
};

const toSceneInput = (
  sceneRow: typeof scene.$inferSelect,
  projectAbsPath: string,
): Parameters<ReturnType<typeof createVideoRenderer>['renderScene']>[0]['scene'] => ({
  sceneId: sceneRow.id,
  projectId: sceneRow.projectId,
  projectAbsPath,
  slug: sceneRow.slug,
  fps: sceneRow.fps,
  width: sceneRow.width,
  height: sceneRow.height,
  durationInFrames: sceneRow.durationInFrames,
});

const pathBaseName = (output: string): string => output.split('/').pop() ?? 'render.mp4';
