import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Actor } from '@/shared/types';
import type { CommandResult } from '@/shared/result';
import type { StudioContainer } from '@/server/container';
import { EFFECT_CATALOG } from '@/modules/effects/domain/effects-catalog';
import { findRenderBlockers, type PreflightScene } from '@/modules/render/application/preflight';
import { isTtsAudioConfigured } from '@/modules/assets/infrastructure/audio-generator';
import { env } from '@/env';
import { defineTool } from './tool-kit';

const id = z.string().min(1);
const confirm = z.literal(true).describe('Must be true: this cannot be undone from MCP.');
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

const unwrap = <T>(result: CommandResult<T>): T => {
  if (result.isErr()) throw result.error;
  return result.value;
};

/** Editing, asset, render, job-control and helper tools. */
export const registerStudioTools = (
  server: McpServer,
  container: StudioContainer,
  actor: Actor,
): void => {
  const q = container.queries;
  const c = container.commands;

  const timelinesOf = async (projectId: string) => {
    const scenes = await q.listScenes(actor, projectId);
    return Promise.all(
      scenes.map(async (scene) => ({
        scene,
        timeline: await q.getSceneTimeline(actor, scene.id),
      })),
    );
  };

  // ── Helpers ─────────────────────────────────────────────────────────────

  defineTool(
    server,
    {
      name: 'studio_status',
      description:
        'Call this first: every project with its clip statuses and unfinished or failed jobs, plus which server features are available.',
      input: {},
      access: 'read',
    },
    async () => {
      const projects = await q.listProjects(actor);
      return {
        features: {
          audioGeneration: isTtsAudioConfigured(),
          draftExportAllowed: env.RENDER_ALLOW_DRAFT,
          maxUploadMb: env.MAX_UPLOAD_MB,
        },
        projects: await Promise.all(
          projects.map(async (project) => {
            const clips: Record<string, number> = {};
            for (const { timeline } of await timelinesOf(project.id)) {
              for (const item of timeline.tracks.flatMap((t) => t.items)) {
                if (item.source === 'prompt') clips[item.status] = (clips[item.status] ?? 0) + 1;
              }
            }
            const jobs = (await q.listJobs(actor, project.id, 100)).filter(
              (job) => job.status !== 'succeeded' && job.status !== 'cancelled',
            );
            return {
              projectId: project.id,
              name: project.name,
              clips,
              jobs: jobs.map((j) => ({ jobId: j.id, kind: j.kind, status: j.status })),
            };
          }),
        ),
      };
    },
  );

  defineTool(
    server,
    {
      name: 'list_effects',
      description:
        'Built-in effects. Kind "item" ids go to set_item_effects, kind "transition" ids to update_track.',
      input: { kind: z.enum(['item', 'transition']).optional() },
      access: 'read',
    },
    async ({ kind }) => ({
      effects: EFFECT_CATALOG.filter((e) => !kind || e.kind === kind).map((e) => ({
        id: e.id,
        kind: e.kind,
        category: e.category,
        name: e.name,
      })),
    }),
  );

  defineTool(
    server,
    {
      name: 'check_render_readiness',
      description:
        'Lists what would block a production export (clips not ready, mixed sizes or fps). Run before rendering.',
      input: { projectId: id, sceneId: id.optional() },
      access: 'read',
    },
    async ({ projectId, sceneId }) => {
      const scenes = new Map<string, PreflightScene>(
        (await timelinesOf(projectId)).map(({ scene, timeline }) => [
          scene.id,
          {
            id: scene.id,
            title: scene.title,
            fps: scene.fps,
            width: scene.width,
            height: scene.height,
            items: timeline.tracks
              .flatMap((t) => t.items)
              .map((item) => ({
                id: item.id,
                source: item.source,
                status: item.status,
                prompt: item.prompt,
                refSceneId: item.refSceneId,
              })),
          },
        ]),
      );
      if (sceneId && !scenes.has(sceneId)) throw new Error('The scene is not in this project.');
      const roots = sceneId ? [sceneId] : [...scenes.keys()];
      const blockers = findRenderBlockers(roots, scenes);
      if (roots.length === 0) blockers.push('The project has no scenes.');
      const formats = new Set(
        roots.map((r) => scenes.get(r)!).map((s) => `${s.width}x${s.height}@${s.fps}`),
      );
      if (formats.size > 1) blockers.push(`Scenes differ in format: ${[...formats].join(', ')}.`);
      return { ready: blockers.length === 0, blockers };
    },
  );

  // ── Jobs ────────────────────────────────────────────────────────────────

  defineTool(
    server,
    {
      name: 'wait_for_job',
      description:
        'Waits up to 50 seconds for a job to finish; call again if done is false. Cheaper than polling get_job.',
      input: { jobId: id, timeoutSeconds: z.number().int().min(1).max(50).optional() },
      access: 'read',
    },
    async ({ jobId, timeoutSeconds = 30 }) => {
      const deadline = Date.now() + timeoutSeconds * 1000;
      let job = await q.getJob(actor, jobId);
      while (!TERMINAL.has(job.status) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        job = await q.getJob(actor, jobId);
      }
      return { done: TERMINAL.has(job.status), job };
    },
  );

  defineTool(
    server,
    {
      name: 'get_job_log',
      description: "A job's latest events (errors, compiler output, progress) for debugging.",
      input: { jobId: id, limit: z.number().int().min(1).max(100).optional() },
      access: 'read',
    },
    async ({ jobId, limit = 30 }) => {
      await q.getJob(actor, jobId); // ownership check before reading events
      const events = await container.events.readAfter(jobId, 0);
      return {
        events: events.slice(-limit).map((e) => JSON.stringify(e.data).slice(0, 1500)),
      };
    },
  );

  defineTool(
    server,
    {
      name: 'cancel_job',
      description: 'Cancels a queued or running job.',
      input: { jobId: id },
    },
    async ({ jobId }) => {
      unwrap(await c.cancelJob(actor, { jobId }));
      return { ok: true };
    },
  );

  defineTool(
    server,
    {
      name: 'retry_failed_jobs',
      description:
        'Continues failed jobs in all your projects that still have attempts left. May spend model credit.',
      input: {},
    },
    async () => unwrap(await c.recoverFailedJobs(actor)),
  );

  defineTool(
    server,
    {
      name: 'generate_pending_items',
      description:
        'Queues generation for every draft, failed or stale prompt clip that has no active job. Spends model credit: use dryRun first to see the count.',
      input: {
        projectId: id,
        dryRun: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    async ({ projectId, dryRun = false, limit = 20 }) => {
      const pending = (await timelinesOf(projectId))
        .flatMap(({ timeline }) => timeline.tracks.flatMap((t) => t.items))
        .filter(
          (item) => item.source === 'prompt' && ['draft', 'failed', 'stale'].includes(item.status),
        );
      const batch = pending.slice(0, limit);
      if (dryRun) return { pending: pending.length, itemIds: batch.map((i) => i.id) };
      const queued: { itemId: string; jobId: string }[] = [];
      const skipped: { itemId: string; reason: string }[] = [];
      for (const item of batch) {
        const result = await c.queueGenerateItem(actor, { itemId: item.id });
        if (result.isOk()) queued.push({ itemId: item.id, jobId: result.value.jobId });
        else skipped.push({ itemId: item.id, reason: result.error.message });
      }
      return { queued, skipped, remaining: pending.length - batch.length };
    },
  );

  // ── Rendering ───────────────────────────────────────────────────────────

  defineTool(
    server,
    {
      name: 'render_scene',
      description: 'Queues an MP4 render of one scene; follow with wait_for_job.',
      input: { sceneId: id },
    },
    async ({ sceneId }) => unwrap(await c.queueRender(actor, { sceneId })),
  );

  defineTool(
    server,
    {
      name: 'render_project',
      description: 'Queues the MP4 export of the whole project; follow with wait_for_job.',
      input: { projectId: id },
    },
    async ({ projectId }) => unwrap(await c.exportProject(actor, { projectId })),
  );

  defineTool(
    server,
    {
      name: 'build_preview',
      description: "Queues a rebuild of a scene's preview bundle.",
      input: { sceneId: id },
    },
    async ({ sceneId }) => unwrap(await c.queuePreview(actor, { sceneId })),
  );

  defineTool(
    server,
    {
      name: 'list_renders',
      description: 'Finished MP4 files of a project, newest first.',
      input: { projectId: id },
      access: 'read',
    },
    async ({ projectId }) => {
      const project = await q.getProject(actor, projectId);
      const directory = path.join(project.projectAbsPath, 'renders');
      const names = await fs.readdir(directory).catch(() => [] as string[]);
      const renders = await Promise.all(
        names
          .filter((name) => name.endsWith('.mp4') && !name.startsWith('.'))
          .map(async (name) => {
            const stat = await fs.stat(path.join(directory, name));
            return { name, bytes: stat.size, createdAt: stat.mtime.toISOString() };
          }),
      );
      return { renders: renders.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
    },
  );

  // ── Editing ─────────────────────────────────────────────────────────────

  defineTool(
    server,
    {
      name: 'update_scene',
      description: "Changes a scene's title, description or duration.",
      input: {
        sceneId: id,
        title: z.string().min(1).optional(),
        description: z.string().optional(),
        durationInFrames: z.number().int().min(30).max(216_000).optional(),
      },
    },
    async (args) => {
      unwrap(await c.updateScene(actor, args));
      return { ok: true };
    },
  );

  defineTool(
    server,
    {
      name: 'delete_scene',
      description: 'Deletes a scene (refused while other timelines reference it).',
      input: { sceneId: id, confirm },
      access: 'destructive',
    },
    async ({ sceneId }) => {
      unwrap(await c.deleteScene(actor, { sceneId }));
      return { ok: true };
    },
  );

  defineTool(
    server,
    {
      name: 'set_item_timing',
      description: 'Moves or resizes a clip. Free: no model call.',
      input: {
        itemId: id,
        startFrame: z.number().int().min(0),
        durationInFrames: z.number().int().min(3).optional(),
      },
    },
    async ({ itemId, startFrame, durationInFrames }) => {
      unwrap(
        durationInFrames === undefined
          ? await c.moveTrackItem(actor, { itemId, startFrame })
          : await c.resizeTrackItem(actor, { itemId, startFrame, durationInFrames }),
      );
      return { ok: true };
    },
  );

  defineTool(
    server,
    {
      name: 'set_item_effects',
      description:
        'Replaces a prompt clip\'s effects (ids from list_effects). A ready clip becomes "stale" until regenerated.',
      input: { itemId: id, effects: z.array(z.string()).max(6) },
    },
    async (args) => {
      unwrap(await c.updateTrackItemEffects(actor, args));
      return { ok: true };
    },
  );

  defineTool(
    server,
    {
      name: 'set_item_audio',
      description: "Sets a clip's volume (0-100) and/or trim start. Free: no model call.",
      input: {
        itemId: id,
        volume: z.number().int().min(0).max(100).optional(),
        trimStartFrame: z.number().int().min(0).optional(),
      },
    },
    async (args) => {
      unwrap(await c.updateTrackItemSettings(actor, args));
      return { ok: true };
    },
  );

  defineTool(
    server,
    {
      name: 'update_track',
      description:
        'Track mixer and transition settings. transition is a transition effect id, or null to remove it.',
      input: {
        trackId: id,
        muted: z.boolean().optional(),
        solo: z.boolean().optional(),
        volume: z.number().int().min(0).max(150).optional(),
        transition: z.string().nullable().optional(),
      },
    },
    async (args) => {
      unwrap(await c.updateTrack(actor, args));
      return { ok: true };
    },
  );

  defineTool(
    server,
    {
      name: 'delete_item',
      description: 'Removes a clip and its generated code folder.',
      input: { itemId: id, confirm },
      access: 'destructive',
    },
    async ({ itemId }) => {
      unwrap(await c.deleteTrackItem(actor, { itemId }));
      return { ok: true };
    },
  );

  // ── Assets & code ───────────────────────────────────────────────────────

  defineTool(
    server,
    {
      name: 'upload_asset',
      description:
        'Uploads a small image, audio, video or font file as base64 (up to about 5 MB; use the web app for larger files).',
      input: { projectId: id, base64: z.string().min(1).max(7_000_000) },
    },
    async ({ projectId, base64 }) =>
      unwrap(await c.uploadAsset(actor, { projectId, bytes: Buffer.from(base64, 'base64') })),
  );

  defineTool(
    server,
    {
      name: 'place_asset',
      description: 'Puts an uploaded asset on a track (track ids come from get_project).',
      input: {
        trackId: id,
        assetId: id,
        startFrame: z.number().int().min(0),
        durationInFrames: z.number().int().min(3),
      },
    },
    async (args) => unwrap(await c.createTrackItem(actor, { ...args, source: 'asset' })),
  );

  defineTool(
    server,
    {
      name: 'list_scene_files',
      description: "Source files of a scene, including each clip's generated code.",
      input: { sceneId: id },
      access: 'read',
    },
    async ({ sceneId }) => ({ files: await q.listSceneFiles(actor, sceneId) }),
  );

  defineTool(
    server,
    {
      name: 'read_scene_file',
      description: 'Reads one .ts, .tsx or .json source file of a scene (read-only).',
      input: { sceneId: id, path: z.string().min(1) },
      access: 'read',
    },
    async (args) => ({
      content: await q.getSceneFileContent(actor, args.sceneId, args.path),
    }),
  );
};
