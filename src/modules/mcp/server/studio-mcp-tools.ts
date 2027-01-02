import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Actor } from '@/shared/types';
import type { CommandResult } from '@/shared/result';
import type { StudioContainer } from '@/server/container';
import { ForbiddenError, InvalidOperationError, NotFoundError } from '@/shared/errors';
import { createSceneContextLoader } from '@/modules/agent/infrastructure/scene-context-loader';
import { ITEM_ENTRY_FILE } from '@/modules/agent/domain/agent';
import { EFFECT_CATALOG } from '@/modules/effects/domain/effects-catalog';
import { findRenderBlockers, type PreflightScene } from '@/modules/render/application/preflight';
import { isTtsAudioConfigured } from '@/modules/assets/infrastructure/qvac-tts-client';
import { env } from '@/env';
import { PREVIEW_TOKEN_TTL_MS, signPreviewToken } from '@/server/signed-url';
import { defineTool } from './tool-kit';
import { renderOutputOf, toEventView, waitForJob } from './mcp-jobs';

const id = z.string().min(1);
const confirm = z.literal(true).describe('Must be true: this cannot be undone from MCP.');

const unwrap = <T>(result: CommandResult<T>): T => {
  if (result.isErr()) throw result.error;
  return result.value;
};

/** write_item_code: at most this many files per submission (entry + extras). */
const MAX_ITEM_FILES = 32;
/** write_item_code: per-file character cap (index.tsx and every extra file). */
const MAX_ITEM_FILE_CHARS = 200_000;
/** download_render: inline the MP4 up to this size; larger files return only the URL. */
const MAX_INLINE_RENDER_BYTES = 100 * 1024 * 1024;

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
        'Long-polls a job until it reaches a terminal status (succeeded, failed, cancelled) or the timeout elapses; returns done, the job and the events since afterSeq. Call again while done is false.',
      input: {
        jobId: id,
        timeoutSeconds: z.number().int().min(1).max(50).optional(),
        afterSeq: z.number().int().min(0).optional(),
      },
      access: 'read',
    },
    async ({ jobId, timeoutSeconds = 30, afterSeq = 0 }) => {
      const { job, events, timedOut } = await waitForJob(
        { container, db: container.db },
        actor,
        jobId,
        timeoutSeconds * 1000,
        1000,
        afterSeq,
      );
      return {
        done: !timedOut,
        timedOut,
        job,
        events: events.slice(-30),
      };
    },
  );

  defineTool(
    server,
    {
      name: 'get_job_log',
      description:
        "A job's events (typecheck and render errors with file and line, progress) for debugging. afterSeq pages forward through newer events.",
      input: {
        jobId: id,
        limit: z.number().int().min(1).max(120).optional(),
        afterSeq: z.number().int().min(0).optional(),
      },
      access: 'read',
    },
    async ({ jobId, limit = 30, afterSeq = 0 }) => {
      const job = await q.getJob(actor, jobId); // ownership check before reading events
      const events = await container.events.readAfter(jobId, afterSeq);
      const tail = events.slice(-limit);
      return {
        job: { id: job.id, kind: job.kind, status: job.status },
        events: tail.map(toEventView),
        nextCursor: events.length > 0 ? events[events.length - 1]!.seq : afterSeq,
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

  // ── Render retrieval ────────────────────────────────────────────────────

  /** The project folder of a render job, after re-checking ownership. */
  const renderProjectOf = async (jobId: string) => {
    const job = await q.getJob(actor, jobId);
    if (
      job.kind !== 'render' ||
      (job.payload.scope !== 'scene' && job.payload.scope !== 'project')
    ) {
      throw new InvalidOperationError('This job is not a video render.');
    }
    const project = await q.getProject(actor, job.projectId);
    return { job, project };
  };

  /** A render job's output file path, when its events recorded one. */
  const renderFileOf = async (jobId: string, projectAbsPath: string) => {
    const output = await renderOutputOf(container, jobId);
    if (!output) throw new NotFoundError('finished render');
    const fileName = output.split('/').pop() ?? '';
    const abs = path.join(projectAbsPath, 'renders', fileName);
    if (
      !path.resolve(abs).startsWith(path.resolve(projectAbsPath, 'renders')) ||
      fileName.startsWith('.')
    ) {
      throw new ForbiddenError('The render path escapes the renders folder.');
    }
    const stat = await fs.stat(abs).catch(() => undefined);
    if (!stat?.isFile()) throw new NotFoundError('render file');
    return { fileName, abs, stat };
  };

  /** The rendered video's length in seconds, from the scenes in the database. */
  const renderDurationOf = async (job: Awaited<ReturnType<typeof q.getJob>>) => {
    if (job.payload.scope === 'scene' && typeof job.payload.sceneId === 'string') {
      const scene = await q.getScene(actor, job.payload.sceneId);
      return scene.durationInFrames / scene.fps;
    }
    const scenes = await q.listScenes(actor, job.projectId);
    if (scenes.length === 0) return null;
    return scenes.reduce((total, s) => total + s.durationInFrames, 0) / scenes[0]!.fps;
  };

  defineTool(
    server,
    {
      name: 'get_render',
      description:
        'The status of a render job (render_scene or render_project); once finished, also the file name, size in bytes and duration in seconds.',
      input: { jobId: id },
      access: 'read',
    },
    async ({ jobId }) => {
      const { job, project } = await renderProjectOf(jobId);
      const base = { jobId: job.id, status: job.status, scope: job.payload.scope };
      if (job.status !== 'succeeded') return base;
      try {
        const { fileName, stat } = await renderFileOf(jobId, project.projectAbsPath);
        return {
          ...base,
          fileName,
          sizeBytes: stat.size,
          durationSeconds: await renderDurationOf(job),
        };
      } catch (error) {
        // The file may have been removed; the status alone is still useful.
        if (error instanceof NotFoundError) return { ...base, error: 'The render file is gone.' };
        throw error;
      }
    },
  );

  defineTool(
    server,
    {
      name: 'download_render',
      description:
        'Returns a finished render: a signed URL that expires in an hour, plus the MP4 itself as an inline resource block when it is not too large.',
      input: { jobId: id },
      access: 'read',
    },
    async ({ jobId }) => {
      const { job, project } = await renderProjectOf(jobId);
      if (job.status !== 'succeeded') {
        throw new InvalidOperationError('There is no finished render for this job yet.');
      }
      const { fileName, abs, stat } = await renderFileOf(jobId, project.projectAbsPath);
      const origin = env.PREVIEW_ORIGIN ?? `http://localhost:${env.PREVIEW_PORT}`;
      const token = signPreviewToken(project.id);
      const meta = {
        jobId: job.id,
        fileName,
        sizeBytes: stat.size,
        url: `${origin}/p/${project.id}/renders/${encodeURIComponent(fileName)}?t=${encodeURIComponent(token)}`,
        expiresAt: new Date(Date.now() + PREVIEW_TOKEN_TTL_MS).toISOString(),
      };
      if (stat.size > MAX_INLINE_RENDER_BYTES) {
        return { ...meta, note: 'The file is too large to inline; download it from the url.' };
      }
      const bytes = await fs.readFile(/*turbopackIgnore: true*/ abs);
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(meta),
          },
          {
            type: 'resource' as const,
            resource: {
              uri: `studio://render/${job.id}/${encodeURIComponent(fileName)}`,
              mimeType: 'video/mp4',
              blob: bytes.toString('base64'),
            },
          },
        ],
      };
    },
  );

  // ── Authored code & stills ──────────────────────────────────────────────

  /** Loads a track item with its scene and project, ownership-scoped. */
  const loadOwnedItem = async (itemId: string) => {
    const context = await createSceneContextLoader(container.db).loadByItem(itemId);
    if (!context) throw new NotFoundError('track item');
    // Ownership: a foreign item must look identical to a missing one.
    const project = await q.getProject(actor, context.projectId);
    return { context, project };
  };

  defineTool(
    server,
    {
      name: 'write_item_code',
      description:
        'Saves client-authored React/Remotion code for one video clip: index.tsx plus optional extra .ts/.tsx files, all inside the clip\'s folder (src/items/<itemId>/). The timeline is recompiled so it imports the component, and by default one verification job is queued (typecheck, still render, compile, commit) with author "mcp". On failure the submitted files are kept for correction; read the diagnostics with get_job_log and resubmit.',
      input: {
        itemId: id,
        code: z.string().min(1).max(MAX_ITEM_FILE_CHARS),
        extraFiles: z
          .array(
            z.object({
              path: z.string().min(1).max(200),
              content: z.string().min(1).max(MAX_ITEM_FILE_CHARS),
            }),
          )
          .max(MAX_ITEM_FILES - 1)
          .optional(),
        generate: z
          .boolean()
          .optional()
          .describe('Queue the verification job (default true); false stores the code only.'),
        idempotencyKey: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            'Retrying with the same key returns the same job instead of queueing a new one.',
          ),
      },
    },
    async ({ itemId, code, extraFiles = [], generate = true, idempotencyKey }) => {
      const { context, project } = await loadOwnedItem(itemId);
      if (context.trackType !== 'video' || context.item.source !== 'prompt') {
        throw new InvalidOperationError(
          'write_item_code is only for prompt clips on a video track.',
        );
      }

      // Path rules: relative, inside the item folder, .ts or .tsx only.
      for (const file of extraFiles) {
        if (file.path.includes('\0') || path.isAbsolute(file.path) || file.path.includes('\\')) {
          throw new ForbiddenError('The path must be relative to the item folder.');
        }
        const normalized = path.posix.normalize(file.path.replace(/\\/g, '/'));
        if (normalized === '.' || normalized.startsWith('..')) {
          throw new ForbiddenError('The path escapes the item folder.');
        }
        const ext = path.extname(normalized);
        if (ext !== '.ts' && ext !== '.tsx') {
          throw new ForbiddenError(
            `Only .ts, .tsx files can be submitted ("${file.path}" is not).`,
          );
        }
      }
      // Idempotency first: an in-flight or succeeded job with the same key is
      // the answer; a failed one lets the (corrected) resubmission queue a
      // new job. Checked before the generating guard so a retry of the same
      // call replays the same job instead of erroring.
      if (idempotencyKey) {
        const existing = (await q.listJobs(actor, context.projectId, 200)).find(
          (candidate) =>
            candidate.kind === 'agent' &&
            candidate.status !== 'failed' &&
            candidate.status !== 'cancelled' &&
            (candidate.payload ?? {}).idempotencyKey === idempotencyKey &&
            (candidate.payload ?? {}).itemId === itemId,
        );
        if (existing) {
          return {
            files: [ITEM_ENTRY_FILE, ...extraFiles.map((f) => f.path)],
            jobId: existing.id,
            idempotent: true,
          };
        }
      }

      if (generate && context.item.status === 'generating') {
        throw new InvalidOperationError(
          'This item is already generating. Wait for the job, then resubmit.',
        );
      }

      // Extras first, the entry file last, so the submitted code always wins.
      for (const file of extraFiles) {
        await container.workspace.writeItemFile(
          project.projectAbsPath,
          context.scene.slug,
          itemId,
          file.path,
          file.content,
        );
      }
      await container.workspace.writeItemFile(
        project.projectAbsPath,
        context.scene.slug,
        itemId,
        ITEM_ENTRY_FILE,
        code,
      );

      // Recompile the timeline so it imports the component right away.
      const compiled = await container.timeline.compile(context.scene.id);
      if (compiled.isErr()) throw compiled.error;

      const queued = generate
        ? unwrap(
            await c.queueGenerateItem(actor, {
              itemId,
              author: 'mcp',
              ...(idempotencyKey ? { idempotencyKey } : {}),
            }),
          )
        : null;
      return {
        files: [ITEM_ENTRY_FILE, ...extraFiles.map((f) => f.path)],
        ...(queued ? { jobId: queued.jobId } : {}),
      };
    },
  );

  defineTool(
    server,
    {
      name: 'render_still',
      description:
        'Queues a still render of one frame of a scene; the finished job holds the stillId for get_still. The optional itemId is recorded for provenance.',
      input: { sceneId: id, frame: z.number().int().min(0), itemId: id.optional() },
    },
    async ({ sceneId, frame, itemId }) => {
      const scene = await q.getScene(actor, sceneId);
      if (itemId) {
        const { context } = await loadOwnedItem(itemId);
        if (context.scene.id !== scene.id) {
          throw new InvalidOperationError('The item is not part of this scene.');
        }
      }
      return unwrap(await c.queueStill(actor, { sceneId, frame, itemId: itemId ?? null }));
    },
  );

  defineTool(
    server,
    {
      name: 'get_still',
      description: 'Returns a rendered still (from render_still) as an MCP image block.',
      input: { stillId: id },
      access: 'read',
    },
    async ({ stillId }) => {
      const { bytes, mimeType } = await q.getAssetContent(actor, stillId);
      const meta = { stillId, mimeType, bytes: bytes.byteLength };
      if (!mimeType.startsWith('image/')) {
        throw new InvalidOperationError('That asset is not a rendered still.');
      }
      return {
        content: [
          { type: 'text' as const, text: JSON.stringify(meta) },
          {
            type: 'image' as const,
            data: Buffer.from(bytes).toString('base64'),
            mimeType,
          },
        ],
      };
    },
  );

  // ── Editing ─────────────────────────────────────────────────────────────

  defineTool(
    server,
    {
      name: 'update_scene',
      description:
        "Changes a scene's title, description or duration, and returns the updated scene.",
      input: {
        sceneId: id,
        title: z.string().min(1).optional(),
        description: z.string().optional(),
        durationInFrames: z.number().int().min(30).max(216_000).optional(),
      },
    },
    async (args) => {
      unwrap(await c.updateScene(actor, args));
      return { scene: await q.getScene(actor, args.sceneId) };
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
