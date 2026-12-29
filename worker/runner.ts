import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DequeuedJob } from 'liteque';
import { job, project, scene, track, trackItem, type Job } from '@/server/db/schema';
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
import { TrackItem } from '@/modules/timeline/domain/track-item';
import { saveItemStateUnscoped } from '@/modules/timeline/infrastructure/track-item-repository';
import { createCopilotConnectionStore } from '@/modules/copilot/infrastructure/copilot-connection-store';
import { SIMULATED_COPILOT_TOKEN } from '@/modules/copilot/domain/simulation';
import { resolveCopilotRuntimeConnection } from '@/modules/copilot/application/resolve-runtime-connection';
import { runProjectAutopilot } from '@/modules/autopilot/application/autopilot';
import { releaseItemsOfFailedJob } from '@/server/jobs/failsafe';
import { maxJobAttempts } from '@/server/jobs/attempts';
import { requeueJob } from '@/server/jobs/recovery';
import { createFileCheckpointStore } from '@/server/jobs/checkpoints';
import { NonRetryableJobError } from '@/server/jobs/non-retryable';
import { assertRenderable, type PreflightScene } from '@/modules/render/application/preflight';
import { env } from '@/env';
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

/**
 * One resolver for every runtime-picking site: a simulated Copilot
 * connection (the offline subscription) works for any user; a real Copilot
 * connection only for GitHub-login users, per the login-method policy.
 */
const resolveUserCopilot = async (
  db: Db,
  userId: string,
): Promise<{ token: string; model: string | null } | null> => {
  const connection = await resolveCopilotRuntimeConnection(userId, {
    connections: createCopilotConnectionStore(db),
    githubAccounts: createGithubAccountStore(db),
  });
  if (!connection) return null;
  if (connection.token === SIMULATED_COPILOT_TOKEN) {
    return { token: connection.token, model: connection.modelId };
  }
  // 'auto (cheapest)' resolves to the subscription's cheapest model.
  const model = isAutoCheapestModel(connection.modelId)
    ? await resolveAutoCopilotModel(connection.token)
    : connection.modelId;
  return { token: connection.token, model };
};

const loadJobRow = (db: Db, jobId: string): Promise<Job | undefined> =>
  db.select().from(job).where(eq(job.id, jobId)).get() as unknown as Promise<Job | undefined>;

/** UUIDs of item folders referenced in a build/render error message. */
const itemIdsInErrorMessage = (message: string): string[] => {
  const ids = new Set<string>();
  const pattern = /items\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g;
  for (const match of message.matchAll(pattern)) ids.add(match[1]!);
  return [...ids];
};

/**
 * Best-effort scene scope (for the activity feed's filters) from a job
 * payload: the scene of an item job, or the scene of a preview job.
 */
const scopeOfJobPayload = async (
  db: Db,
  payload: Record<string, unknown>,
): Promise<{ sceneId?: string; itemId?: string }> => {
  if (typeof payload.itemId === 'string') {
    const itemRow = await db
      .select({ trackId: trackItem.trackId })
      .from(trackItem)
      .where(eq(trackItem.id, payload.itemId))
      .get();
    if (!itemRow) return { itemId: payload.itemId };
    const trackRow = await db
      .select({ sceneId: track.sceneId })
      .from(track)
      .where(eq(track.id, itemRow.trackId))
      .get();
    return { itemId: payload.itemId, sceneId: trackRow?.sceneId };
  }
  if (typeof payload.sceneId === 'string') return { sceneId: payload.sceneId };
  return {};
};

/**
 * Quarantines an item whose generated component breaks the scene build:
 * whatever its status, a component that cannot bundle must not keep the
 * whole scene's preview hostage. The item is demoted to `failed`, its
 * broken source folder is removed (git history keeps the last good
 * version) and the timeline rebuilds it as a placeholder until the user
 * regenerates it.
 */
const quarantineBrokenItem = async (
  deps: {
    db: Db;
    workspace: StudioContainer['workspace'];
    appendEvent: (jobId: string, data: { type: string } & Record<string, unknown>) => Promise<void>;
  },
  jobId: string,
  itemId: string,
  reason: string,
): Promise<boolean> => {
  const { db, workspace } = deps;
  const itemRow = await db.select().from(trackItem).where(eq(trackItem.id, itemId)).get();
  if (!itemRow || itemRow.source !== 'prompt') return false;
  await saveItemStateUnscoped(db, TrackItem.from(itemRow).markFailed().snapshot);
  const trackRow = await db
    .select({ sceneId: track.sceneId })
    .from(track)
    .where(eq(track.id, itemRow.trackId))
    .get();
  if (trackRow) {
    const sceneRow = await db
      .select({
        slug: scene.slug,
        projectId: scene.projectId,
        projectAbsPath: project.projectAbsPath,
      })
      .from(scene)
      .innerJoin(project, eq(scene.projectId, project.id))
      .where(eq(scene.id, trackRow.sceneId))
      .get();
    if (sceneRow) {
      await workspace.deleteItemFolder(sceneRow.projectAbsPath, sceneRow.slug, itemId);
    }
  }
  await deps.appendEvent(jobId, { type: 'item-failed', itemId, error: reason });
  return true;
};

/**
 * The worker's job dispatcher. It reuses the same handlers as the web app;
 * ownership is rechecked when the job runs, not only when queued.
 */
export const createRunJob = (container: StudioContainer) => {
  const db = container.db;
  const checkpoints = createFileCheckpointStore();

  /** Blocks exports that would ship placeholders or mismatched formats. */
  const preflight = async (
    projectId: string,
    rootSceneIds: string[],
    emit: (data: { type: string } & Record<string, unknown>) => Promise<void>,
  ): Promise<void> => {
    const scenes = new Map<string, PreflightScene>();
    for (const sceneRow of await db
      .select()
      .from(scene)
      .where(eq(scene.projectId, projectId))
      .all()) {
      const items = await db
        .select({ item: trackItem })
        .from(trackItem)
        .innerJoin(track, eq(trackItem.trackId, track.id))
        .where(eq(track.sceneId, sceneRow.id))
        .all();
      scenes.set(sceneRow.id, { ...sceneRow, items: items.map((row) => row.item) });
    }
    const warnings = assertRenderable(rootSceneIds, scenes, {
      allowDraft: env.RENDER_ALLOW_DRAFT,
    });
    if (warnings.length > 0) {
      await emit({
        type: 'validation-warning',
        message: `Draft export: ${warnings.length} clip(s) are not ready.`,
        error: warnings.join('\n'),
      });
    }
  };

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
        const slug = sceneRow.scene.slug;
        const buildScene = async (): Promise<void> => {
          const startedAt = Date.now();
          const command = `esbuild bundle scenes/${slug} -> .preview/${sceneId}`;
          try {
            await createPreviewBuilder().build(
              {
                sceneId: sceneRow.scene.id,
                projectId: sceneRow.scene.projectId,
                projectAbsPath: sceneRow.projectAbsPath,
                slug,
                fps: sceneRow.scene.fps,
                width: sceneRow.scene.width,
                height: sceneRow.scene.height,
                durationInFrames: sceneRow.scene.durationInFrames,
              },
              async (message) => emit({ type: 'build-progress', message, sceneId }),
            );
            await emit({
              type: 'command',
              command,
              durationMs: Date.now() - startedAt,
              ok: true,
              sceneId,
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await emit({
              type: 'command',
              command,
              durationMs: Date.now() - startedAt,
              ok: false,
              error: message,
              sceneId,
            });
            throw error;
          }
        };
        await emit({ type: 'build', message: 'Building the preview bundle.', sceneId });
        try {
          await buildScene();
        } catch (firstError) {
          // Self-repair 1: the timeline may be stale or hand-broken — rebuild
          // it from the database (the source of truth) and try again.
          const firstMessage =
            firstError instanceof Error ? firstError.message : String(firstError);
          await emit({
            type: 'build-repair',
            message: `The preview build failed; recompiling the timeline from the database and retrying. (${firstMessage.split('\n')[0]})`,
            sceneId,
          });
          const recompiled = await container.timeline.compile(sceneId, { enqueuePreview: false });
          if (recompiled.isErr()) {
            throw new Error(
              `The preview repair could not recompile the timeline: ${recompiled.error.message}`,
            );
          }
          try {
            await buildScene();
          } catch (secondError) {
            // Self-repair 2: one broken item component must not hold the
            // whole scene hostage — quarantine it (placeholder until
            // regenerated) and rebuild so the scene keeps playing.
            const secondMessage =
              secondError instanceof Error ? secondError.message : String(secondError);
            const brokenItemIds = itemIdsInErrorMessage(secondMessage);
            if (brokenItemIds.length === 0) throw secondError;
            await emit({
              type: 'build-repair',
              message: `A generated component breaks the bundle — quarantining ${brokenItemIds.length} item(s) and rebuilding without them.`,
              sceneId,
            });
            for (const itemId of brokenItemIds) {
              await quarantineBrokenItem(
                {
                  db,
                  workspace: container.workspace,
                  appendEvent: (jobId, data) => container.events.append(jobId, data),
                },
                row.id,
                itemId,
                'Its component failed to bundle and was quarantined; regenerate the item.',
              );
            }
            const rebuilt = await container.timeline.compile(sceneId, { enqueuePreview: false });
            if (rebuilt.isErr()) {
              throw new Error(
                `The preview repair could not recompile the timeline: ${rebuilt.error.message}`,
              );
            }
            await buildScene();
          }
        }
        await emit({
          type: 'build-complete',
          message: `Preview bundle ready · ${sceneRow.scene.title}`,
          sceneId,
        });
        return;
      }

      case 'render': {
        const scope = z.enum(['scene', 'project']).parse(payload.scope);
        const renderer = createVideoRenderer();
        let lastPercent = -1;
        const emitProgress = (value: number) => {
          const percent = Math.round(value * 100);
          if (percent === lastPercent) return; // one event per percent, not per frame
          lastPercent = percent;
          void emit({ type: 'render-progress', value: percent });
        };
        /** Renders with a timed command log entry for the verbose feed. */
        const renderWithLog = async <T>(command: string, fn: () => Promise<T>): Promise<T> => {
          const startedAt = Date.now();
          try {
            const result = await fn();
            await emit({ type: 'command', command, durationMs: Date.now() - startedAt, ok: true });
            return result;
          } catch (error) {
            await emit({
              type: 'command',
              command,
              durationMs: Date.now() - startedAt,
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            });
            throw error;
          }
        };

        if (scope === 'scene') {
          const sceneId = z.string().parse(payload.sceneId);
          const sceneRow = await loadSceneWithProject(db, sceneId);
          if (!sceneRow) throw new Error('The scene no longer exists.');
          await preflight(row.projectId, [sceneId], emit);
          await emit({
            type: 'render-start',
            message: `Rendering scene "${sceneRow.scene.title}".`,
            sceneId,
          });
          const command = `remotion render scenes/${sceneRow.scene.slug} --codec=h264`;
          const renderOnce = () =>
            renderWithLog(command, () =>
              renderer.renderScene({
                projectAbsPath: sceneRow.projectAbsPath,
                scene: toSceneInput(sceneRow.scene, sceneRow.projectAbsPath),
                onProgress: emitProgress,
                signal,
              }),
            );
          let output: string;
          try {
            output = await renderOnce();
          } catch (error) {
            if (signal.aborted) throw error;
            // Self-repair: a stale or broken timeline is the most common
            // render failure — recompile from the database and retry once.
            await emit({
              type: 'render-repair',
              message: `The render failed; recompiling the timeline and retrying once. (${
                (error instanceof Error ? error.message : String(error)).split('\n')[0]
              })`,
              sceneId,
            });
            const recompiled = await container.timeline.compile(sceneId, {
              enqueuePreview: false,
            });
            if (recompiled.isErr()) {
              throw new Error(
                `The render repair could not recompile the timeline: ${recompiled.error.message}`,
              );
            }
            output = await renderOnce();
          }
          await emit({ type: 'render-done', output, fileName: pathBaseName(output) });
          return;
        }

        const projectId = z.string().parse(payload.projectId);
        const projectRow = await db.select().from(project).where(eq(project.id, projectId)).get();
        if (!projectRow) throw new Error('The project no longer exists.');
        const scenes = (
          await db.select().from(scene).where(eq(scene.projectId, projectId)).all()
        ).sort((a, b) => a.position - b.position);
        await preflight(
          projectId,
          scenes.map((s) => s.id),
          emit,
        );
        await emit({ type: 'render-start', message: `Exporting ${scenes.length} scenes.` });
        const command = `remotion render project (${scenes.length} scenes) --codec=h264`;
        const renderOnce = () =>
          renderWithLog(command, () =>
            renderer.renderProject({
              projectAbsPath: projectRow.projectAbsPath,
              scenes: scenes.map((sceneRow) => toSceneInput(sceneRow, projectRow.projectAbsPath)),
              onProgress: emitProgress,
              signal,
            }),
          );
        let output: string;
        try {
          output = await renderOnce();
        } catch (error) {
          if (signal.aborted) throw error;
          await emit({
            type: 'render-repair',
            message: `The export failed; recompiling every timeline and retrying once. (${
              (error instanceof Error ? error.message : String(error)).split('\n')[0]
            })`,
          });
          for (const sceneRow of scenes) {
            const recompiled = await container.timeline.compile(sceneRow.id, {
              enqueuePreview: false,
            });
            if (recompiled.isErr()) {
              throw new Error(
                `The export repair could not recompile scene ${sceneRow.slug}: ${recompiled.error.message}`,
              );
            }
          }
          output = await renderOnce();
        }
        await emit({ type: 'render-done', output, fileName: pathBaseName(output) });
        return;
      }

      case 'agent': {
        const itemId = z.string().parse(payload.itemId);
        // Login-method policy: Copilot only for GitHub-login users (their
        // current GitHub OAuth token) — or the simulated subscription
        // any user opted into; custom provider keys for the rest.
        const providerStore = createProviderConfigStore(db, {
          encrypt: encryptToken,
          decrypt: decryptToken,
        });
        const resolveCopilot = (userId: string) => resolveUserCopilot(db, userId);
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
          checkpoints,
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
          checkpoints,
          createScene: container.commands.createScene,
          updateScene: container.commands.updateScene,
          createTrackItem: container.commands.createTrackItem,
          deleteTrackItem: container.commands.deleteTrackItem,
          resolveRuntime: async (userId: string) => {
            const providerStore = createProviderConfigStore(db, {
              encrypt: encryptToken,
              decrypt: decryptToken,
            });
            const factory = createAgentRuntimeFactory({
              resolveCopilot: () => resolveUserCopilot(db, userId),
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
        const result = await autopilot.execute(actor, row.projectId, emit, signal, row.id);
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
          checkpoints,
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

    // Verbose worker log: this run's scope (for the activity feed filters)
    // and duration, bookended by worker-start / worker-finish events.
    const claimedAt = Date.now();
    const scope = await scopeOfJobPayload(db, (row.payload ?? {}) as Record<string, unknown>);
    const attempt = await container.events.startAttempt(row.id);
    await emit({
      type: 'worker-start',
      kind: row.kind,
      attempt,
      maxAttempts: maxJobAttempts(),
      ...scope,
    });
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
        await emit({
          type: 'worker-finish',
          kind: row.kind,
          status: 'cancelled',
          durationMs: Date.now() - claimedAt,
          ...scope,
        });
        return;
      }
      await container.events.setStatus(row.id, 'succeeded');
      await emit({ type: 'status', status: 'succeeded' });
      await emit({
        type: 'worker-finish',
        kind: row.kind,
        status: 'succeeded',
        durationMs: Date.now() - claimedAt,
        ...scope,
      });
    } catch (error) {
      clearInterval(cancelTimer);
      // Only a user cancel is final. A queue timeout also aborts the signal,
      // but that job is unfinished work and must be retried.
      const userCancelled = await isCancelled();
      const timedOut = !userCancelled && dequeued.abortSignal.aborted;
      if (userCancelled || (!timedOut && (isJobCancelledError(error) || signal.aborted))) {
        await container.events.setStatus(row.id, 'cancelled');
        await emit({ type: 'status', status: 'cancelled' });
        await emit({
          type: 'worker-finish',
          kind: row.kind,
          status: 'cancelled',
          durationMs: Date.now() - claimedAt,
          ...scope,
        });
        await releaseItemsOfFailedJob(
          { db, appendEvent: (jobId, data) => container.events.append(jobId, data) },
          row.id,
          row.kind,
          row.payload,
          'The job was cancelled while it was running.',
        );
        return;
      }
      const message = timedOut
        ? `The job exceeded the ${env.JOB_TIMEOUT_SECS}s time limit.`
        : error instanceof Error
          ? error.message
          : String(error);
      logger.error({ jobId: row.id, error: message, attempt }, 'job failed');
      await container.events.setStatus(row.id, 'failed', message);
      await emit({ type: 'status', status: 'failed', error: message, attempt });
      await emit({
        type: 'worker-finish',
        kind: row.kind,
        status: 'failed',
        durationMs: Date.now() - claimedAt,
        ...scope,
      });
      // Failsafe: whatever crashed, the item must not hang in `generating`.
      await releaseItemsOfFailedJob(
        { db, appendEvent: (jobId, data) => container.events.append(jobId, data) },
        row.id,
        row.kind,
        row.payload,
        message,
      );
      if (error instanceof NonRetryableJobError && !timedOut) {
        // Spend the attempt budget so boot recovery does not replay it either.
        await db.update(job).set({ attempts: maxJobAttempts() }).where(eq(job.id, row.id));
        return;
      }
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
