import { z } from 'zod';
import type { Result } from 'neverthrow';
import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { isDomainError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import type { StudioContainer } from '@/server/container';
import type { AudioGenerationCapability } from '@/modules/assets/application/ports';
import { getTtsAudioCapability } from '@/modules/assets/infrastructure/audio-generator';
import {
  isSubstantiveItemBrief,
  ITEM_BRIEF_REJECTION,
  STUDIO_FULL_GUIDE,
} from '@/shared/studio-guide';
import { ITEM_ENTRY_FILE } from '@/modules/agent/domain/agent';
import { ITEM_EFFECTS, TRANSITION_EFFECTS } from '@/modules/effects/domain/effects-catalog';
import { FINAL_SCENE_TITLE } from '@/modules/autopilot/application/autopilot';
import { jobWithEvents, renderOutputOf, requireProject, toJobView, waitForJob } from './mcp-jobs';

/**
 * The studio's built-in MCP server: every app capability as MCP tools, so
 * external agents (Claude Desktop, Cursor, …) can drive the whole studio —
 * from an empty project to a finished, rendered MP4 — without touching any
 * other endpoint. One server per request; the actor comes from the Bearer
 * token, and every tool scopes through the project owner like the UI does.
 */

const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
});

const toolError = (message: string) => ({
  isError: true as const,
  content: [{ type: 'text' as const, text: message }],
});

type Handler = (args: Record<string, unknown>) => Promise<unknown>;

/** Registers one tool, mapping DomainErrors to MCP tool errors. */
const tool = (
  server: McpServer,
  name: string,
  description: string,
  inputShape: z.ZodRawShape,
  handler: Handler,
): void => {
  server.registerTool(
    name,
    { description, inputSchema: inputShape },
    async (args: Record<string, unknown>) => {
      try {
        const result = await handler(args);
        // Handlers that build MCP content themselves (images, file resources)
        // pass through; everything else is JSON text.
        const isRawContent =
          result != null &&
          typeof result === 'object' &&
          Array.isArray((result as { content?: unknown }).content) &&
          (result as { content: { type: string }[] }).content.some((part) => part.type !== 'text');
        return isRawContent ? (result as never) : text(result);
      } catch (error) {
        const message = isDomainError(error)
          ? error.message
          : error instanceof Error
            ? error.message
            : 'The tool failed.';
        return toolError(message);
      }
    },
  );
};

/** Unwraps a command result, turning its error into a thrown DomainError. */
const unwrap = <T, E extends Error>(result: Result<T, E>): T => {
  if (result.isErr()) throw result.error;
  return result.value;
};

const MAX_UPLOAD_BASE64_CHARS = 140 * 1024 * 1024; // 100 MB of bytes, base64-encoded
const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;
const MAX_CODE_FILE_BYTES = 512 * 1024;

const decodeBase64 = (value: string, what: string): Uint8Array => {
  const trimmed = value.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(trimmed)) {
    throw new Error(
      `${what} must be base64 (standard alphabet, optional data: URL prefix stripped).`,
    );
  }
  return new Uint8Array(Buffer.from(trimmed, 'base64'));
};

/** `data:<mime>;base64,…` and plain base64 both work. */
const stripDataUrl = (value: string): string => value.replace(/^data:[^;,]+;base64,/i, '');

const id = z.string().min(1);
const frames = z.number().int().min(0);
const duration = z.number().int().min(15);

export const createStudioMcpServer = (
  container: StudioContainer,
  actor: Actor,
  configuredAudioGeneration?: AudioGenerationCapability,
): McpServer => {
  const audioGeneration = configuredAudioGeneration ?? getTtsAudioCapability();
  const server = new McpServer(
    { name: 'ai-remotion-studio', version: '2.0.0' },
    {
      instructions: [
        'Drive the AI Remotion Studio with exactly the tools below — there are no others; never invent endpoints, fields or workflows.',
        'Everything long-running is a background job: queue it (generate_item, autopilot_project, render_scene, render_project), then call wait_for_job until it returns a terminal status (succeeded, failed, cancelled); get_job returns the job with its events (errors, typecheck diagnostics, progress).',
        'A finished video is fetched with get_render (metadata + download URL) or download_render (the MP4 as base64).',
        'Without a model key, clips are authored by YOU: write_item_code stores your React/Remotion component for a video prompt item and queues the verification job (typecheck, still render, compile, commit). Read the brief rules in the guide below and render_still to check your work.',
        `TTS provider: ${audioGeneration.provider} (${audioGeneration.available ? 'available' : 'unavailable'}). Call audio_status to check it. When available, use generate_audio for spoken narration; TTS does not create music or sound effects.`,
        '',
        STUDIO_FULL_GUIDE,
      ].join('\n'),
    },
  );

  const q = container.queries;
  const c = container.commands;
  const workspace = container.workspace;

  const timelineOf = async (sceneId: string) => ({
    id: sceneId,
    timeline: await q.getSceneTimeline(actor, sceneId).catch(() => null),
  });

  // ── Projects ─────────────────────────────────────────────────────────────

  tool(
    server,
    'audio_status',
    'Reports the configured text-to-speech provider and whether audio generation is ready. TTS creates spoken narration, not music or sound effects.',
    {},
    async () => ({
      available: audioGeneration.available,
      provider: audioGeneration.provider,
      type: 'text-to-speech',
      setup: audioGeneration.available
        ? null
        : audioGeneration.provider.startsWith('qvac')
          ? 'Run `npm run tts:models:download`, then restart the worker.'
          : 'Configure AUDIO_TTS_BASE_URL, AUDIO_TTS_MODEL and AUDIO_TTS_API_KEY.',
    }),
  );

  tool(server, 'list_projects', 'Lists every project with scene counts.', {}, async () => ({
    projects: await q.listProjects(actor),
  }));

  tool(
    server,
    'get_project',
    'Full project state: prompt, memory.md, every scene with its tracks and items (ids you need for every other tool).',
    { projectId: id },
    async (args) => {
      const projectId = id.parse(args.projectId);
      const project = await q.getProject(actor, projectId);
      const scenes = await q.listScenes(actor, projectId);
      const memory = await workspace.readMemoryFile(project.projectAbsPath);
      const withTimelines = await Promise.all(
        scenes.map(async (scene) => ({
          id: scene.id,
          title: scene.title,
          description: scene.description,
          slug: scene.slug,
          position: scene.position,
          fps: scene.fps,
          width: scene.width,
          height: scene.height,
          durationInFrames: scene.durationInFrames,
          timeline: await q.getSceneTimeline(actor, scene.id).catch(() => null),
        })),
      );
      return {
        id: project.id,
        name: project.name,
        description: project.description,
        prompt: project.prompt,
        memory,
        scenes: withTimelines,
      };
    },
  );

  tool(
    server,
    'create_project',
    'Creates a project. The optional prompt lets the autopilot agent plan all scenes from it.',
    { name: z.string().min(1), prompt: z.string().optional(), description: z.string().optional() },
    async (args) => ({
      projectId: unwrap(
        await c.createProject(actor, {
          name: z.string().parse(args.name),
          prompt: (args.prompt as string | undefined) ?? null,
          description: (args.description as string | undefined) ?? null,
        }),
      ).id,
    }),
  );

  tool(
    server,
    'update_project',
    'Updates a project: its name, description and/or the project-level prompt the autopilot plans every scene from.',
    {
      projectId: id,
      name: z.string().min(1).optional(),
      description: z.string().nullable().optional(),
      prompt: z.string().min(1).optional(),
    },
    async (args) => {
      const patch: Record<string, unknown> = { projectId: id.parse(args.projectId) };
      if (args.name !== undefined) patch.name = z.string().min(1).parse(args.name);
      if (args.description !== undefined) {
        patch.description = z.string().nullable().parse(args.description);
      }
      if (args.prompt !== undefined) patch.prompt = z.string().min(1).parse(args.prompt);
      unwrap(await c.updateProject(actor, patch as never));
      return { ok: true };
    },
  );

  tool(
    server,
    'update_project_prompt',
    'Sets the project-level prompt the autopilot agent plans every scene from (kept for older clients; update_project does the same and more).',
    { projectId: id, prompt: z.string().min(1) },
    async (args) => {
      unwrap(
        await c.updateProject(actor, {
          projectId: id.parse(args.projectId),
          prompt: z.string().parse(args.prompt),
        }),
      );
      return { ok: true };
    },
  );

  tool(
    server,
    'delete_project',
    'Deletes a project with its scenes, items, assets and workspace folder. Irreversible.',
    { projectId: id },
    async (args) => {
      unwrap(await c.deleteProject(actor, { projectId: id.parse(args.projectId) }));
      return { ok: true };
    },
  );

  // ── memory.md ───────────────────────────────────────────────────────────

  tool(
    server,
    'read_memory',
    "Reads the project's agent memory (memory.md).",
    { projectId: id },
    async (args) => {
      const project = await q.getProject(actor, id.parse(args.projectId));
      return { content: await workspace.readMemoryFile(project.projectAbsPath) };
    },
  );

  tool(
    server,
    'write_memory',
    "Replaces the project's agent memory (memory.md) — the autopilot reads it before planning.",
    { projectId: id, content: z.string().max(200_000) },
    async (args) => {
      const project = await q.getProject(actor, id.parse(args.projectId));
      await workspace.writeMemoryFile(project.projectAbsPath, z.string().parse(args.content));
      return { ok: true };
    },
  );

  // ── Scenes ──────────────────────────────────────────────────────────────

  tool(
    server,
    'create_scene',
    'Creates a scene (auto-scaffolds its Remotion folder and default video/audio tracks). fps defaults to 30, size to 1920x1080, duration to 300 frames.',
    {
      projectId: id,
      title: z.string().min(1),
      description: z.string().optional(),
      durationInFrames: frames.optional(),
      fps: z.number().int().min(12).max(60).optional(),
      width: z.number().int().min(16).max(7680).optional(),
      height: z.number().int().min(16).max(4320).optional(),
    },
    async (args) => {
      const scene = unwrap(
        await c.createScene(actor, {
          projectId: id.parse(args.projectId),
          title: z.string().parse(args.title),
          description: (args.description as string | undefined) ?? null,
          ...(args.durationInFrames != null
            ? { durationInFrames: frames.parse(args.durationInFrames) }
            : {}),
          ...(args.fps != null ? { fps: z.number().int().parse(args.fps) } : {}),
          ...(args.width != null ? { width: z.number().int().parse(args.width) } : {}),
          ...(args.height != null ? { height: z.number().int().parse(args.height) } : {}),
        }),
      );
      return { sceneId: scene.id, slug: scene.slug };
    },
  );

  tool(
    server,
    'get_scene',
    'One scene with its timeline (tracks + items with ids, frames, status) and its source file list.',
    { sceneId: id },
    async (args) => {
      const sceneId = id.parse(args.sceneId);
      const scene = await q.getScene(actor, sceneId);
      const files = await q.listSceneFiles(actor, sceneId);
      return { ...scene, ...(await timelineOf(sceneId)), files };
    },
  );

  tool(
    server,
    'update_scene',
    "Updates a scene's title, description, duration (frames), fps, size or position (order in the project).",
    {
      sceneId: id,
      title: z.string().min(1).optional(),
      description: z.string().nullable().optional(),
      durationInFrames: frames.optional(),
      fps: z.number().int().min(12).max(60).optional(),
      width: z.number().int().min(16).max(7680).optional(),
      height: z.number().int().min(16).max(4320).optional(),
      position: z.number().int().min(0).optional(),
    },
    async (args) => {
      const patch: Record<string, unknown> = { sceneId: id.parse(args.sceneId) };
      if (args.title !== undefined) patch.title = z.string().min(1).parse(args.title);
      if (args.description !== undefined) {
        patch.description = z.string().nullable().parse(args.description);
      }
      if (args.durationInFrames !== undefined) {
        patch.durationInFrames = frames.parse(args.durationInFrames);
      }
      if (args.fps !== undefined) patch.fps = z.number().int().parse(args.fps);
      if (args.width !== undefined) patch.width = z.number().int().parse(args.width);
      if (args.height !== undefined) patch.height = z.number().int().parse(args.height);
      if (args.position !== undefined) patch.position = z.number().int().parse(args.position);
      unwrap(await c.updateScene(actor, patch as never));
      return { ok: true };
    },
  );

  tool(
    server,
    'delete_scene',
    'Deletes a scene (refused while another scene references it, e.g. the Final Cut).',
    { sceneId: id },
    async (args) => {
      unwrap(await c.deleteScene(actor, { sceneId: id.parse(args.sceneId) }));
      return { ok: true };
    },
  );

  tool(
    server,
    'list_scene_files',
    'Lists the source files of a scene: its generated timeline/Root, the audio helper and every item component folder.',
    { sceneId: id },
    async (args) => ({ files: await q.listSceneFiles(actor, id.parse(args.sceneId)) }),
  );

  tool(
    server,
    'read_scene_file',
    'Reads one .ts/.tsx/.json file of a scene (e.g. "timeline.generated.tsx" or "items/<itemId>/index.tsx").',
    { sceneId: id, path: z.string().min(1) },
    async (args) => ({
      path: z.string().parse(args.path),
      content: await q.getSceneFileContent(
        actor,
        id.parse(args.sceneId),
        z.string().parse(args.path),
      ),
    }),
  );

  // ── Timeline: tracks & items ─────────────────────────────────────────────

  tool(
    server,
    'create_track_item',
    'Adds a clip to a scene\'s existing video or audio track (tracks are auto-created with every scene — there is no create_track). source "prompt" (default): the prompt must be a FULL creative brief, never a bare label like "Intro" — video items: subject, on-screen text verbatim, style, palette, motion beats; audio items: exact words to speak, with no directions or metadata. The configured TTS provider creates speech only, not music or sound effects. source "asset": assetId (audio on audio tracks; image/video on video tracks). source "scene": refSceneId, plays another scene of the project as a clip (how the Final Cut is assembled). Without startFrame it is placed after the last item on that track. Generation is queued separately with generate_item, or use generate_audio to create and queue narration in one call.',
    {
      sceneId: id,
      trackType: z.enum(['video', 'audio']),
      source: z.enum(['prompt', 'asset', 'scene']).optional(),
      prompt: z.string().optional(),
      assetId: id.optional(),
      refSceneId: id.optional(),
      startFrame: frames.optional(),
      durationInFrames: duration.optional(),
      trimStartFrame: frames.optional(),
      volume: z.number().int().min(0).max(100).optional(),
      effects: z.array(z.string()).max(6).optional(),
    },
    async (args) => {
      const sceneId = id.parse(args.sceneId);
      const trackType = z.enum(['video', 'audio']).parse(args.trackType);
      const source = z.enum(['prompt', 'asset', 'scene']).parse(args.source ?? 'prompt');
      const timeline = await q.getSceneTimeline(actor, sceneId);
      const track = timeline.tracks.find((t) => t.type === trackType);
      if (!track) throw new Error(`The scene has no ${trackType} track.`);
      let startFrame = frames.optional().parse(args.startFrame);
      if (startFrame == null) {
        startFrame = track.items.reduce(
          (end, item) => Math.max(end, item.startFrame + item.durationInFrames),
          0,
        );
      }
      const prompt =
        source === 'prompt'
          ? trackType === 'audio'
            ? z.string().trim().min(1).parse(args.prompt)
            : z.string().parse(args.prompt)
          : null;
      if (prompt !== null && trackType === 'video' && !isSubstantiveItemBrief(prompt)) {
        throw new Error(ITEM_BRIEF_REJECTION);
      }
      const { itemId } = unwrap(
        await c.createTrackItem(actor, {
          trackId: track.id,
          source,
          prompt,
          assetId: source === 'asset' ? id.parse(args.assetId) : null,
          refSceneId: source === 'scene' ? id.parse(args.refSceneId) : null,
          startFrame,
          durationInFrames: duration.optional().parse(args.durationInFrames) ?? 90,
          ...(args.trimStartFrame != null
            ? { trimStartFrame: frames.parse(args.trimStartFrame) }
            : {}),
          ...(args.volume != null ? { volume: z.number().int().parse(args.volume) } : {}),
          ...(Array.isArray(args.effects)
            ? { effects: z.array(z.string()).parse(args.effects) }
            : {}),
        }),
      );
      return { itemId, trackId: track.id, startFrame };
    },
  );

  tool(
    server,
    'generate_audio',
    `Creates a prompt-based voice-over item on a scene's audio track and queues it with ${audioGeneration.provider}. Supply only the exact text to speak. Requires audio_status.available=true.`,
    {
      sceneId: id,
      prompt: z
        .string()
        .trim()
        .min(1)
        .max(4000)
        .describe('Exact words to speak; no directions or metadata.'),
      startFrame: frames.optional(),
      durationInFrames: duration.optional(),
      volume: z.number().int().min(0).max(100).optional(),
    },
    async (args) => {
      if (!audioGeneration.available) {
        throw new Error(
          `Text-to-speech is unavailable (${audioGeneration.provider}). Call audio_status for setup instructions.`,
        );
      }

      const sceneId = id.parse(args.sceneId);
      const timeline = await q.getSceneTimeline(actor, sceneId);
      const track = timeline.tracks.find((candidate) => candidate.type === 'audio');
      if (!track) throw new Error('The scene has no audio track.');
      const startFrame =
        frames.optional().parse(args.startFrame) ??
        track.items.reduce(
          (end, item) => Math.max(end, item.startFrame + item.durationInFrames),
          0,
        );
      const { itemId } = unwrap(
        await c.createTrackItem(actor, {
          trackId: track.id,
          source: 'prompt',
          prompt: z.string().trim().min(1).max(4000).parse(args.prompt),
          startFrame,
          durationInFrames: duration.optional().parse(args.durationInFrames) ?? 90,
          ...(args.volume != null ? { volume: z.number().int().parse(args.volume) } : {}),
        }),
      );
      const queued = await c.queueGenerateItem(actor, { itemId });
      if (queued.isErr()) {
        throw new Error(
          `Audio item ${itemId} was created, but its TTS job could not be queued: ${queued.error.message}`,
        );
      }
      return { itemId, jobId: queued.value.jobId, trackId: track.id, startFrame };
    },
  );

  /** The item plus its workspace coordinates (scene slug, project folder). */
  const loadItem = (itemId: string) => q.getItemContext(actor, itemId);

  tool(
    server,
    'update_item_prompt',
    "Rewrites a prompt item's prompt (what the writing agent generates for it) and marks a ready item stale. Like create_track_item, write a full creative brief, never a bare label.",
    { itemId: id, prompt: z.string().min(1) },
    async (args) => {
      unwrap(
        await c.updateTrackItemPrompt(actor, {
          itemId: id.parse(args.itemId),
          prompt: z.string().parse(args.prompt),
        }),
      );
      return { ok: true };
    },
  );

  tool(
    server,
    'update_item',
    'Moves and/or resizes a clip (startFrame, durationInFrames in frames). Generated components rescale themselves.',
    { itemId: id, startFrame: frames.optional(), durationInFrames: duration.optional() },
    async (args) => {
      const itemId = id.parse(args.itemId);
      const loaded = await loadItem(itemId);
      const startFrame = frames.optional().parse(args.startFrame) ?? loaded.item.startFrame;
      const durationInFrames =
        duration.optional().parse(args.durationInFrames) ?? loaded.item.durationInFrames;
      unwrap(await c.resizeTrackItem(actor, { itemId, startFrame, durationInFrames }));
      return { ok: true };
    },
  );

  tool(
    server,
    'update_item_settings',
    "Sets a clip's volume (0-100) and/or trim start frame (for asset clips).",
    {
      itemId: id,
      volume: z.number().int().min(0).max(100).optional(),
      trimStartFrame: frames.optional(),
    },
    async (args) => {
      unwrap(
        await c.updateTrackItemSettings(actor, {
          itemId: id.parse(args.itemId),
          ...(args.volume != null ? { volume: z.number().int().parse(args.volume) } : {}),
          ...(args.trimStartFrame != null
            ? { trimStartFrame: frames.parse(args.trimStartFrame) }
            : {}),
        }),
      );
      return { ok: true };
    },
  );

  tool(
    server,
    'update_item_effects',
    'Selects up to 6 built-in effect ids (see list_effects) on a prompt item; a ready item becomes stale until regenerated.',
    { itemId: id, effects: z.array(z.string()).max(6) },
    async (args) => {
      unwrap(
        await c.updateTrackItemEffects(actor, {
          itemId: id.parse(args.itemId),
          effects: z.array(z.string()).parse(args.effects),
        }),
      );
      return { ok: true };
    },
  );

  tool(
    server,
    'delete_item',
    'Removes a clip from its track together with its generated component.',
    { itemId: id },
    async (args) => {
      unwrap(await c.deleteTrackItem(actor, { itemId: id.parse(args.itemId) }));
      return { ok: true };
    },
  );

  tool(
    server,
    'update_track',
    'Updates a track: title, mixer (volume 0-150 percent, muted, solo), locked (blocks every edit), or transition between consecutive video clips (id from list_effects, or null).',
    {
      trackId: id,
      title: z.string().min(1).max(40).optional(),
      volume: z.number().int().min(0).max(150).optional(),
      muted: z.boolean().optional(),
      solo: z.boolean().optional(),
      locked: z.boolean().optional(),
      transition: z.string().nullable().optional(),
    },
    async (args) => {
      const patch: Record<string, unknown> = { trackId: id.parse(args.trackId) };
      if (args.title !== undefined) patch.title = z.string().parse(args.title);
      if (args.volume !== undefined) patch.volume = z.number().int().parse(args.volume);
      if (args.muted !== undefined) patch.muted = z.boolean().parse(args.muted);
      if (args.solo !== undefined) patch.solo = z.boolean().parse(args.solo);
      if (args.locked !== undefined) patch.locked = z.boolean().parse(args.locked);
      if (args.transition !== undefined) {
        patch.transition = z.string().nullable().parse(args.transition);
      }
      unwrap(await c.updateTrack(actor, patch as never));
      return { ok: true };
    },
  );

  tool(
    server,
    'list_effects',
    'The built-in effects catalog: effects selectable per clip (update_item_effects) and transitions selectable per video track (update_track).',
    {},
    async () => ({
      itemEffects: ITEM_EFFECTS.map((effect) => ({
        id: effect.id,
        name: effect.name,
        category: effect.category,
        description: effect.description,
      })),
      transitions: TRANSITION_EFFECTS.map((effect) => ({
        id: effect.id,
        name: effect.name,
        description: effect.description,
      })),
    }),
  );

  // ── Assets ───────────────────────────────────────────────────────────────

  tool(
    server,
    'upload_asset',
    'Uploads a file into the project\'s assets: data is base64 (a data: URL works too). Accepted: WAV/MP3/M4A/OGG audio, PNG/JPEG/WebP/GIF images, MP4/WebM video, WOFF2 fonts — the real file content is checked. Returns the assetId for create_track_item(source="asset").',
    { projectId: id, data: z.string().min(16) },
    async (args) => {
      const projectId = id.parse(args.projectId);
      await requireProject(container, actor, projectId);
      const encoded = stripDataUrl(z.string().parse(args.data));
      if (encoded.length > MAX_UPLOAD_BASE64_CHARS) {
        throw new Error('The file is too large: uploads are capped at 100 MB.');
      }
      const bytes = decodeBase64(encoded, 'data');
      const { assetId } = unwrap(await c.uploadAsset(actor, { projectId, bytes }));
      const assets = await q.listAssets(actor, projectId);
      return { assetId, asset: assets.find((asset) => asset.id === assetId) ?? null };
    },
  );

  tool(
    server,
    'list_assets',
    "Lists a project's uploaded assets (audio, image, video, font).",
    { projectId: id },
    async (args) => ({ assets: await q.listAssets(actor, id.parse(args.projectId)) }),
  );

  tool(
    server,
    'delete_asset',
    'Deletes an uploaded asset (refused while a prompt or clip uses it).',
    { assetId: id },
    async (args) => {
      unwrap(await c.deleteAsset(actor, { assetId: id.parse(args.assetId) }));
      return { ok: true };
    },
  );

  // ── Clip code ────────────────────────────────────────────────────────────

  tool(
    server,
    'write_item_code',
    `Authors a video prompt item's component yourself (the writing agent is skipped). code is the entry file ${ITEM_ENTRY_FILE}: a default-exported React component with no props, every value a pure function of useCurrentFrame() (see the brief rules: allowed imports remotion, react, @remotion/*, three, @react-three/fiber and relative files; no Math.random, no network). extraFiles are optional sibling files ({path, content}) in the item folder. The files are stored, the timeline is compiled, and — unless generate is false — a verification job is queued: typecheck, a rendered still, compile and commit. Wait for it with wait_for_job and fix the reported errors by calling this again.`,
    {
      itemId: id,
      code: z.string().min(1),
      extraFiles: z
        .array(z.object({ path: z.string().min(1), content: z.string() }))
        .max(20)
        .optional(),
      generate: z.boolean().optional(),
    },
    async (args) => {
      const itemId = id.parse(args.itemId);
      const code = z.string().parse(args.code);
      const extraFiles = (args.extraFiles as { path: string; content: string }[] | undefined) ?? [];
      const loaded = await loadItem(itemId);
      if (loaded.item.source !== 'prompt') {
        throw new Error('Only prompt items take authored code.');
      }
      if (loaded.trackType !== 'video') {
        throw new Error('Only video items take authored code; audio items are generated.');
      }
      if (loaded.item.status === 'generating') {
        throw new Error('This item is already generating; wait for its job to finish first.');
      }
      const files = [{ path: ITEM_ENTRY_FILE, content: code }, ...extraFiles];
      let total = 0;
      for (const file of files) {
        total += Buffer.byteLength(file.content, 'utf8');
        if (Buffer.byteLength(file.content, 'utf8') > MAX_CODE_FILE_BYTES) {
          throw new Error(`The file ${file.path} is too large (512 KB per file).`);
        }
      }
      if (total > 2 * 1024 * 1024) throw new Error('The item code is too large (2 MB per item).');
      for (const file of files) {
        // writeItemFile rejects absolute paths, escapes and other extensions.
        await workspace.writeItemFile(
          loaded.projectAbsPath,
          loaded.sceneSlug,
          itemId,
          file.path,
          file.content,
        );
      }
      await container.timeline.compile(loaded.sceneId, { enqueuePreview: false });
      const result: Record<string, unknown> = {
        itemId,
        files: files.map((file) => file.path),
        sceneId: loaded.sceneId,
      };
      if (args.generate !== false) {
        const { jobId } = unwrap(await c.queueGenerateItem(actor, { itemId, author: 'mcp' }));
        result.jobId = jobId;
      }
      return result;
    },
  );

  tool(
    server,
    'render_still',
    'Queues a still render of one scene frame (default: the middle of the scene) — the worker bundles the scene and renders a PNG. wait_for_job, then get_still returns the image.',
    { sceneId: id, frame: frames.optional() },
    async (args) => {
      const sceneId = id.parse(args.sceneId);
      const scene = await q.getScene(actor, sceneId);
      const { jobId } = await container.queue.enqueue({
        projectId: scene.projectId,
        kind: 'still',
        payload: {
          sceneId,
          ...(args.frame != null ? { frame: frames.parse(args.frame) } : {}),
        },
      });
      return { jobId };
    },
  );

  tool(
    server,
    'get_still',
    'The PNG of a finished still job, returned as an image so you can look at a clip before rendering the video.',
    { jobId: id },
    async (args) => {
      const jobId = id.parse(args.jobId);
      const job = await q.getJob(actor, jobId);
      if (job.kind !== 'still') throw new Error('This job is not a still render.');
      if (job.status !== 'succeeded') {
        throw new Error(`The still is ${job.status}.${job.error ? ` ${job.error}` : ''}`);
      }
      const events = await container.events.readAfter(jobId, 0);
      const done = [...events].reverse().find((event) => event.data.type === 'still-done');
      const output = done && typeof done.data.output === 'string' ? done.data.output : null;
      if (!done || !output) throw new Error('The still finished without an output file.');
      const project = await q.getProject(actor, job.projectId);
      const stillsRoot = path.resolve(project.projectAbsPath, '.stills');
      const resolved = path.resolve(output);
      if (!resolved.startsWith(stillsRoot + path.sep)) {
        throw new Error('The still is not inside the project.');
      }
      const png = await fs.readFile(resolved);
      return {
        content: [
          { type: 'image' as const, data: png.toString('base64'), mimeType: 'image/png' },
          ...text({ jobId, fileName: path.basename(resolved), frame: done.data.frame ?? null })
            .content,
        ],
      };
    },
  );

  // ── Generation ──────────────────────────────────────────────────────────

  tool(
    server,
    'generate_item',
    'Queues the writing-agent job for a video prompt item or the TTS job for an audio prompt item. Use generate_audio to create and queue a voice-over in one call. With author="mcp" the component must already be on disk (write_item_code with generate=false) and is only verified.',
    { itemId: id, author: z.enum(['model', 'mcp']).optional() },
    async (args) => {
      const { jobId } = unwrap(
        await c.queueGenerateItem(actor, {
          itemId: id.parse(args.itemId),
          ...(args.author != null ? { author: z.enum(['model', 'mcp']).parse(args.author) } : {}),
        }),
      );
      return { jobId };
    },
  );

  tool(
    server,
    'autopilot_project',
    'Queues the single-agent autopilot: it reads the project prompt and memory.md, plans every scene, creates the items, queues their generation jobs and (re)assembles the Final Cut scene.',
    { projectId: id },
    async (args) => ({
      jobId: unwrap(await c.queueProjectAutopilot(actor, { projectId: id.parse(args.projectId) }))
        .jobId,
    }),
  );

  tool(
    server,
    'get_job',
    'One background job with its status and its events (errors, typecheck diagnostics, render progress, autopilot milestones).',
    { jobId: id, afterSeq: z.number().int().min(0).optional() },
    async (args) =>
      jobWithEvents(
        container,
        actor,
        id.parse(args.jobId),
        z
          .number()
          .int()
          .min(0)
          .parse(args.afterSeq ?? 0),
      ),
  );

  tool(
    server,
    'wait_for_job',
    'Long-polls a job until it succeeds, fails or is cancelled (timeoutSeconds up to 120, then timedOut=true — call again). Returns the job and the events seen while waiting.',
    {
      jobId: id,
      timeoutSeconds: z.number().int().min(1).max(120).optional(),
      afterSeq: z.number().int().min(0).optional(),
    },
    async (args) => {
      const jobId = id.parse(args.jobId);
      const timeoutSeconds = z
        .number()
        .int()
        .min(1)
        .max(120)
        .parse(args.timeoutSeconds ?? 60);
      const afterSeq = z
        .number()
        .int()
        .min(0)
        .parse(args.afterSeq ?? 0);
      return waitForJob(
        { container, db: container.db },
        actor,
        jobId,
        timeoutSeconds * 1000,
        500,
        afterSeq,
      );
    },
  );

  tool(
    server,
    'list_jobs',
    'Recent jobs of a project (autopilot, generation, preview, render), newest first.',
    { projectId: id, limit: z.number().int().min(1).max(100).optional() },
    async (args) => ({
      jobs: (
        await q.listJobs(
          actor,
          id.parse(args.projectId),
          z
            .number()
            .int()
            .min(1)
            .max(100)
            .parse(args.limit ?? 20),
        )
      ).map(toJobView),
    }),
  );

  tool(server, 'cancel_job', 'Cancels a queued or running job.', { jobId: id }, async (args) => {
    unwrap(await c.cancelJob(actor, { jobId: id.parse(args.jobId) }));
    return { ok: true };
  });

  tool(
    server,
    'recover_jobs',
    'Requeues every failed job of your projects (poison pills are reported and skipped).',
    {},
    async () => ({ jobs: unwrap(await c.recoverFailedJobs(actor)).jobs }),
  );

  // ── Render ───────────────────────────────────────────────────────────────

  tool(
    server,
    'render_scene',
    'Queues an H.264 MP4 render of one scene. Poll with wait_for_job, then get_render / download_render.',
    { sceneId: id },
    async (args) => ({
      jobId: unwrap(await c.queueRender(actor, { sceneId: id.parse(args.sceneId) })).jobId,
    }),
  );

  tool(
    server,
    'render_project',
    'Queues an H.264 MP4 export of the whole project: the Final Cut scene when the autopilot assembled one, otherwise every scene in order.',
    { projectId: id },
    async (args) => ({
      jobId: unwrap(await c.exportProject(actor, { projectId: id.parse(args.projectId) })).jobId,
    }),
  );

  tool(
    server,
    'get_render',
    "A render job's result: status, and for a finished render the file name, size, output path and downloadUrl (fetch it with the same Bearer token, or use download_render).",
    { jobId: id },
    async (args) => {
      const jobId = id.parse(args.jobId);
      const job = await q.getJob(actor, jobId);
      const view: Record<string, unknown> = { job: toJobView(job) };
      if (job.kind !== 'render') throw new Error('This job is not a render.');
      const output = job.status === 'succeeded' ? await renderOutputOf(container, jobId) : null;
      if (output) {
        const stat = await fs.stat(output).catch(() => null);
        Object.assign(view, {
          fileName: path.basename(output),
          output,
          sizeBytes: stat?.size ?? null,
          downloadUrl: `/api/jobs/${jobId}/download`,
        });
      }
      return view;
    },
  );

  tool(
    server,
    'download_render',
    "A finished render as a base64 MP4 resource (resource.blob). For large files prefer get_render's downloadUrl.",
    { jobId: id },
    async (args) => {
      const jobId = id.parse(args.jobId);
      const job = await q.getJob(actor, jobId);
      if (job.kind !== 'render' || job.status !== 'succeeded') {
        throw new Error('This job has no finished render yet.');
      }
      const output = await renderOutputOf(container, jobId);
      if (!output) throw new Error('The render finished without an output file.');
      const project = await q.getProject(actor, job.projectId);
      const rendersRoot = path.resolve(project.projectAbsPath, 'renders');
      const resolved = path.resolve(output);
      if (!resolved.startsWith(rendersRoot + path.sep)) {
        throw new Error('The render file is not inside the project.');
      }
      const stat = await fs.stat(resolved).catch(() => null);
      if (!stat?.isFile()) throw new Error('The render file is gone.');
      if (stat.size > MAX_DOWNLOAD_BYTES) {
        throw new Error("The render is larger than 300 MB; use get_render's downloadUrl instead.");
      }
      const bytes = await fs.readFile(resolved);
      return {
        content: [
          {
            type: 'resource' as const,
            resource: {
              uri: `studio://render/${jobId}`,
              mimeType: 'video/mp4',
              blob: bytes.toString('base64'),
            },
          },
        ],
      };
    },
  );

  /** The Final Cut helper: assembles (or rebuilds) the project's final-cut scene. */
  const assembleFinalCut = async (projectId: string) => {
    const scenes = await q.listScenes(actor, projectId);
    const content = scenes.filter((scene) => scene.title !== FINAL_SCENE_TITLE);
    if (content.length === 0) throw new Error('The project has no scenes to assemble.');
    let master = scenes.find((scene) => scene.title === FINAL_SCENE_TITLE);
    const totalFrames = content.reduce((sum, scene) => sum + scene.durationInFrames, 0);
    if (!master) {
      master = unwrap(
        await c.createScene(actor, {
          projectId,
          title: FINAL_SCENE_TITLE,
          description: 'Final renderable output — every scene of the project assembled in order.',
          durationInFrames: totalFrames,
        }),
      );
    } else if (master.durationInFrames !== totalFrames) {
      unwrap(await c.updateScene(actor, { sceneId: master.id, durationInFrames: totalFrames }));
    }
    const timeline = await q.getSceneTimeline(actor, master.id);
    const videoTrack = timeline.tracks.find((track) => track.type === 'video');
    if (!videoTrack) throw new Error('The final cut has no video track.');
    for (const previous of videoTrack.items) {
      unwrap(await c.deleteTrackItem(actor, { itemId: previous.id }));
    }
    const itemIds: string[] = [];
    let cursor = 0;
    for (const scene of content) {
      const { itemId } = unwrap(
        await c.createTrackItem(actor, {
          trackId: videoTrack.id,
          source: 'scene',
          refSceneId: scene.id,
          startFrame: cursor,
          durationInFrames: scene.durationInFrames,
        }),
      );
      itemIds.push(itemId);
      cursor += scene.durationInFrames;
    }
    return { sceneId: master.id, durationInFrames: cursor, itemIds };
  };

  tool(
    server,
    'assemble_final_cut',
    'Creates or rebuilds the project\'s "Final Cut" scene: every other scene as a scene-reference clip, back to back in position order — the single renderable output of the project (render_project exports it). Music/voice-over for the whole video goes on its audio track.',
    { projectId: id },
    async (args) => {
      const projectId = id.parse(args.projectId);
      await requireProject(container, actor, projectId);
      return assembleFinalCut(projectId);
    },
  );

  return server;
};
