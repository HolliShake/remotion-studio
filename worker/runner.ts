import fs from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DequeuedJob } from 'liteque';
import { job, project, scene, type Job } from '@/server/db/schema';
import type { Db } from '@/server/db/db';
import type { LitequePayload } from '@/server/jobs/queue';
import { isJobCancelledError } from '@/server/jobs/cancelled';
import { isMcpAuthoredJob } from '@/server/jobs/authored';
import { logger } from '@/server/logger';
import type { StudioContainer } from '@/server/container';
import { createSceneContextLoader } from '@/modules/agent/infrastructure/scene-context-loader';
import { createTypeChecker } from '@/modules/agent/infrastructure/type-checker';
import {
  createStillRenderer,
  createVideoRenderer,
} from '@/modules/agent/infrastructure/remotion-renderers';
import { createAgentRuntimeFactory } from '@/modules/agent/infrastructure/runtime-factory';
import { createSuppliedCodeRuntime } from '@/modules/agent/infrastructure/supplied-code-runtime';
import { runAgentGenerationJob } from '@/modules/agent/application/orchestrator';
import { runAudioGenerationJob } from '@/modules/agent/application/audio-job';
import { createPreviewBuilder } from '@/modules/render/infrastructure/preview-builder';
import {
  PROJECT_EXPORT_PRESETS,
  PROJECT_EXPORT_PRESET_IDS,
} from '@/modules/render/domain/project-export-presets';
import { saveItemStateUnscoped } from '@/modules/timeline/infrastructure/track-item-repository';
import { createCopilotConnectionStore } from '@/modules/copilot/infrastructure/copilot-connection-store';
import { runProjectAutopilot } from '@/modules/autopilot/application/autopilot';
import { createProjectRepository } from '@/modules/projects/infrastructure/project-repository';
import { createSceneRepository } from '@/modules/scenes/infrastructure/scene-repository';
import { createTrackRepository } from '@/modules/timeline/infrastructure/track-repository';
import { createTrackItemRepository } from '@/modules/timeline/infrastructure/track-item-repository';
import { decryptToken, encryptToken } from '@/modules/copilot/infrastructure/copilot-token-cipher';
import { createGithubAccountStore } from '@/modules/ai-settings/infrastructure/github-account-repository';
import { createProviderConfigStore } from '@/modules/ai-settings/infrastructure/ai-settings-repositories';
import { createAudioGenerator } from '@/modules/assets/infrastructure/qvac-tts-client';
import { createAssetRepository } from '@/modules/assets/infrastructure/asset-repository';
import {
  createAssetInspector,
  createAssetStore,
  createWaveformComputer,
} from '@/modules/assets/infrastructure/asset-store';

const PayloadSchema = z.object({ jobId: z.string() });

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
        await createPreviewBuilder().build({
          sceneId: sceneRow.scene.id,
          projectId: sceneRow.scene.projectId,
          projectAbsPath: sceneRow.projectAbsPath,
          slug: sceneRow.scene.slug,
          fps: sceneRow.scene.fps,
          width: sceneRow.scene.width,
          height: sceneRow.scene.height,
          durationInFrames: sceneRow.scene.durationInFrames,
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
        const presetId = z.enum(PROJECT_EXPORT_PRESET_IDS).parse(payload.preset ?? 'desktop');
        const preset = PROJECT_EXPORT_PRESETS[presetId];
        await emit({ type: 'render-start', message: `Exporting ${scenes.length} scenes.` });
        const output = await renderer.renderProject({
          projectAbsPath: projectRow.projectAbsPath,
          scenes: scenes.map((sceneRow) => toSceneInput(sceneRow, projectRow.projectAbsPath)),
          outputSize: { width: preset.width, height: preset.height },
          onProgress: emitProgress,
        });
        await emit({ type: 'render-done', output, fileName: pathBaseName(output) });
        return;
      }

      case 'still': {
        // One frame of a scene as a PNG, registered as a generated image
        // asset so the client can read it back with get_still(stillId).
        const sceneId = z.string().parse(payload.sceneId);
        const frame = z.number().int().min(0).parse(payload.frame);
        const sceneRow = await loadSceneWithProject(db, sceneId);
        if (!sceneRow) throw new Error('The scene no longer exists.');
        await emit({
          type: 'render-start',
          message: `Rendering a still of "${sceneRow.scene.title}" at frame ${frame}.`,
        });
        const output = await createStillRenderer().renderStill({
          projectAbsPath: sceneRow.projectAbsPath,
          sceneSlug: sceneRow.scene.slug,
          sceneId: sceneRow.scene.id,
          frame,
        });
        const bytes = new Uint8Array(await fs.readFile(output));
        const stillId = crypto.randomUUID();
        const store = createAssetStore();
        const relativePath = await store.save(sceneRow.projectAbsPath, stillId, bytes, 'png');
        // The temp file under .stills is served from assets/ instead.
        await fs.rm(output, { force: true });
        await createAssetRepository(db).create({
          id: stillId,
          projectId: sceneRow.scene.projectId,
          kind: 'image',
          origin: 'generated',
          relativePath,
          mimeType: 'image/png',
          durationMs: null,
          waveform: null,
        });
        await emit({
          type: 'render-done',
          output: relativePath,
          fileName: pathBaseName(relativePath),
          stillId,
          frame,
        });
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
          return row ? { token: row.decryptToken(), model: row.modelId } : null;
        };
        const resolveProvider = async (userId: string) => {
          const row = await providerStore.findByUser(userId);
          return row
            ? { provider: row.provider, apiKey: row.decryptKey(), model: row.model ?? '' }
            : null;
        };
        // MCP-authored code (write_item_code) verifies on the supplied-code
        // runtime: no model loop, one verification pass, never a repair.
        const modelRuntimeFactory = createAgentRuntimeFactory({ resolveCopilot, resolveProvider });
        await runAgentGenerationJob({
          contextLoader: createSceneContextLoader(db),
          workspace: container.workspace,
          typeChecker: createTypeChecker(),
          stillRenderer: createStillRenderer(),
          timeline: container.timeline,
          saveItemState: (item) => saveItemStateUnscoped(db, item),
          createAgentRuntime: isMcpAuthoredJob(row)
            ? () => createSuppliedCodeRuntime()
            : modelRuntimeFactory,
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
          createTrackItem: container.commands.createTrackItem,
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
              return conn ? { token: conn.decryptToken(), model: conn.modelId } : null;
            };
            const factory = createAgentRuntimeFactory({
              resolveCopilot,
              resolveProvider: async () => {
                const row = await providerStore.findByUser(userId);
                return row
                  ? { provider: row.provider, apiKey: row.decryptKey(), model: row.model ?? '' }
                  : null;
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
          audioGenerator: createAudioGenerator(),
          waveform: createWaveformComputer(),
          inspector: createAssetInspector(),
          assets: createAssetRepository(db),
          store: createAssetStore(),
          items: createTrackItemRepository(db),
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
      return;
    }
    const row = await loadJobRow(db, parsed.data.jobId);
    if (!row) {
      logger.warn({ jobId: parsed.data.jobId }, 'job row missing; skipping');
      return;
    }
    if (row.status === 'cancelled') return;

    const emit = (data: { type: string } & Record<string, unknown>) =>
      container.events.append(row.id, data);

    await db
      .update(job)
      .set({ status: 'running', attempts: row.attempts + 1, updatedAt: new Date() })
      .where(eq(job.id, row.id));
    await emit({ type: 'status', status: 'running' });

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
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      logger.error({ jobId: row.id, error: message }, 'job failed');
      await container.events.setStatus(row.id, 'failed', message);
      await emit({ type: 'status', status: 'failed', error: message });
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
