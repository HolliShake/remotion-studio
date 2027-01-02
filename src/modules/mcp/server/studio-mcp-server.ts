import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { InvalidOperationError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import type { StudioContainer } from '@/server/container';
import { MAX_SPEECH_CHARS } from '@/modules/assets/application/speech';
import { createSceneContextLoader } from '@/modules/agent/infrastructure/scene-context-loader';
import { env } from '@/env';
import { registerStudioTools } from './studio-mcp-tools';
import { toolError } from './tool-kit';

/**
 * The studio's built-in MCP server: every app capability as MCP tools, so
 * external agents (Claude Desktop, Cursor, …) can drive the whole studio.
 * One server per request; the actor comes from the Bearer token.
 */

const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
});

/**
 * A handler normally returns plain data (serialized as text). When it returns
 * an object with a `content` array — e.g. to include an audio block — that
 * MCP tool result is passed through unchanged.
 */
const asToolResult = (value: unknown): CallToolResult => {
  if (
    value &&
    typeof value === 'object' &&
    'content' in value &&
    Array.isArray((value as { content?: unknown }).content)
  ) {
    return value as CallToolResult;
  }
  return text(value);
};

/** An MCP audio content block (the client can play or save it). */
const audioContent = (bytes: Uint8Array, mimeType: string) => ({
  type: 'audio' as const,
  data: Buffer.from(bytes).toString('base64'),
  mimeType,
});

const voiceControls = {
  voice: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe(
      'A preset id listed in tts_status (e.g. "en-female", "en-male") or a raw provider voice id (Supertonic F1–F5, M1–M5).',
    ),
  speed: z.number().positive().max(4).optional(),
  language: z.string().min(2).max(16).optional(),
};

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
        return asToolResult(await handler(args));
      } catch (error) {
        return toolError(error);
      }
    },
  );
};

export const createStudioMcpServer = (container: StudioContainer, actor: Actor): McpServer => {
  const server = new McpServer(
    { name: 'ai-remotion-studio', version: '1.0.0' },
    {
      instructions:
        'Drive the AI Remotion Studio: projects, scenes, timeline items, generation jobs, project memory and autopilot. Scene generation runs as background jobs — queue them, then wait_for_job. For narration, use tts_speak_in_scene to turn text into speech attached to a scene (tts_status shows the speech provider), or tts_speak for a standalone audio asset and tts_attach to place any audio asset on a scene timeline. To author clip code yourself (no model key needed), create the clip, then write_item_code and wait_for_job: the studio typechecks, renders a still and compiles it exactly like a model-written clip; on failure read get_job_log, fix the code and resubmit. Inspect frames with render_still + get_still, then render_project, get_render and download_render for the finished MP4.',
    },
  );

  const q = container.queries;
  const c = container.commands;

  // ── Projects ─────────────────────────────────────────────────────────────

  tool(server, 'list_projects', 'Lists every project with scene counts.', {}, async () => ({
    projects: await q.listProjects(actor),
  }));

  tool(
    server,
    'get_project',
    'Full project state: prompt, memory.md, every scene with its tracks and items.',
    { projectId: z.string() },
    async (args) => {
      const projectId = z.string().parse(args.projectId);
      const project = await q.getProject(actor, projectId);
      const scenes = await q.listScenes(actor, projectId);
      const memory = await container.workspace.readMemoryFile(project.projectAbsPath);
      const withTimelines = await Promise.all(
        scenes.map(async (scene) => ({
          id: scene.id,
          title: scene.title,
          description: scene.description,
          fps: scene.fps,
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
    async (args) => {
      const result = await c.createProject(actor, {
        name: z.string().parse(args.name),
        prompt: (args.prompt as string | undefined) ?? null,
        description: (args.description as string | undefined) ?? null,
      });
      if (result.isErr()) throw result.error;
      return { projectId: result.value.id };
    },
  );

  tool(
    server,
    'update_project_prompt',
    'Sets the project-level prompt the autopilot agent plans every scene from.',
    { projectId: z.string(), prompt: z.string().min(1) },
    async (args) => {
      const result = await c.updateProject(actor, {
        projectId: z.string().parse(args.projectId),
        prompt: z.string().parse(args.prompt),
      });
      if (result.isErr()) throw result.error;
      return { ok: true };
    },
  );

  // ── memory.md ───────────────────────────────────────────────────────────

  tool(
    server,
    'read_memory',
    "Reads the project's agent memory (memory.md).",
    { projectId: z.string() },
    async (args) => {
      const project = await q.getProject(actor, z.string().parse(args.projectId));
      return { content: await container.workspace.readMemoryFile(project.projectAbsPath) };
    },
  );

  tool(
    server,
    'write_memory',
    "Replaces the project's agent memory (memory.md) — the autopilot reads it before planning.",
    { projectId: z.string(), content: z.string().max(200_000) },
    async (args) => {
      const project = await q.getProject(actor, z.string().parse(args.projectId));
      await container.workspace.writeMemoryFile(
        project.projectAbsPath,
        z.string().parse(args.content),
      );
      return { ok: true };
    },
  );

  // ── Scenes & timeline ───────────────────────────────────────────────────

  tool(
    server,
    'create_scene',
    'Creates a scene (auto-scaffolds its Remotion folder and default video/audio tracks).',
    {
      projectId: z.string(),
      title: z.string().min(1),
      description: z.string().optional(),
      durationInFrames: z.number().int().min(30).max(216_000).optional(),
    },
    async (args) => {
      const result = await c.createScene(actor, {
        projectId: z.string().parse(args.projectId),
        title: z.string().parse(args.title),
        description: (args.description as string | undefined) ?? null,
        ...(args.durationInFrames != null
          ? { durationInFrames: z.number().int().parse(args.durationInFrames) }
          : {}),
      });
      if (result.isErr()) throw result.error;
      return { sceneId: result.value.id };
    },
  );

  tool(
    server,
    'create_track_item',
    'Adds a prompt item to a scene track (video or audio). Without startFrame it is placed after the last item on that track. Generation is queued separately with generate_item.',
    {
      sceneId: z.string(),
      trackType: z.enum(['video', 'audio']),
      prompt: z.string().min(1),
      startFrame: z.number().int().min(0).optional(),
      durationInFrames: z.number().int().min(15).optional(),
    },
    async (args) => {
      const sceneId = z.string().parse(args.sceneId);
      const trackType = z.enum(['video', 'audio']).parse(args.trackType);
      const timeline = await q.getSceneTimeline(actor, sceneId);
      const track = timeline.tracks.find((t) => t.type === trackType);
      if (!track) throw new Error(`The scene has no ${trackType} track.`);
      let startFrame = z.number().int().min(0).optional().parse(args.startFrame);
      if (startFrame == null) {
        startFrame = track.items.reduce(
          (end, item) => Math.max(end, item.startFrame + item.durationInFrames),
          0,
        );
      }
      const result = await c.createTrackItem(actor, {
        trackId: track.id,
        source: 'prompt',
        prompt: z.string().parse(args.prompt),
        startFrame,
        durationInFrames: z.number().int().min(15).optional().parse(args.durationInFrames) ?? 90,
      });
      if (result.isErr()) throw result.error;
      return { itemId: result.value.itemId };
    },
  );

  tool(
    server,
    'update_item_prompt',
    "Rewrites a prompt item's prompt (what the writing agent generates for it).",
    { itemId: z.string(), prompt: z.string().min(1) },
    async (args) => {
      const result = await c.updateTrackItemPrompt(actor, {
        itemId: z.string().parse(args.itemId),
        prompt: z.string().parse(args.prompt),
      });
      if (result.isErr()) throw result.error;
      return { ok: true };
    },
  );

  // ── Generation ──────────────────────────────────────────────────────────

  /**
   * True when a writing model would run the generation job: the user's stored
   * Copilot connection or provider key, or one configured in the environment.
   * Without one, the worker falls back to the local template runtime, whose
   * deterministic template would overwrite the clip's authored code — so MCP
   * clients are kept off generate_item for video clips and use write_item_code.
   */
  const modelProviderConfigured = async (userId: string): Promise<boolean> => {
    const githubAccount = await container.aiSettings.githubAccounts.findByUser(userId);
    if (githubAccount && (await container.copilot.connections.findByUser(userId))) return true;
    if (await container.aiSettings.providerConfigs.findByUser(userId)) return true;
    if (env.AGENT_RUNTIME && env.AGENT_RUNTIME !== 'local') return true;
    return Boolean(env.COPILOT_GITHUB_TOKEN || env.ANTHROPIC_API_KEY);
  };

  tool(
    server,
    'generate_item',
    'Queues the writing-agent job for a prompt item on a video track, or the speech job for a prompt item on an audio track (the prompt is spoken). Without a model provider configured, video items are refused: use write_item_code to author the clip yourself.',
    { itemId: z.string() },
    async (args) => {
      const itemId = z.string().parse(args.itemId);
      const context = await createSceneContextLoader(container.db).loadByItem(itemId);
      if (context) {
        // Ownership: a foreign item must look identical to a missing one.
        const owned = await container.queries
          .getProject(actor, context.projectId)
          .then(() => true)
          .catch(() => false);
        if (
          owned &&
          context.trackType === 'video' &&
          !(await modelProviderConfigured(context.userId))
        ) {
          throw new InvalidOperationError(
            'No model provider is configured, so generate_item would fall back to the local template runtime, which overwrites the clip code with a template. Author the clip with write_item_code instead.',
          );
        }
      }
      const result = await c.queueGenerateItem(actor, { itemId });
      if (result.isErr()) throw result.error;
      return { jobId: result.value.jobId };
    },
  );

  tool(
    server,
    'autopilot_project',
    'Queues the single-agent autopilot: it reads the project prompt and memory.md, plans every scene, creates the items and queues their generation jobs.',
    { projectId: z.string() },
    async (args) => {
      const result = await c.queueProjectAutopilot(actor, {
        projectId: z.string().parse(args.projectId),
      });
      if (result.isErr()) throw result.error;
      return { jobId: result.value.jobId };
    },
  );

  tool(
    server,
    'get_job',
    'One background job (autopilot, generation, preview, render) with its status.',
    { jobId: z.string() },
    async (args) => q.getJob(actor, z.string().parse(args.jobId)),
  );

  tool(
    server,
    'list_jobs',
    'Recent jobs of a project (autopilot, generation, preview, render).',
    { projectId: z.string(), limit: z.number().int().min(1).max(100).optional() },
    async (args) => ({
      jobs: await q.listJobs(
        actor,
        z.string().parse(args.projectId),
        z.number().int().min(1).max(100).optional().parse(args.limit) ?? 20,
      ),
    }),
  );

  tool(
    server,
    'list_assets',
    "Lists a project's uploaded and generated assets (audio, image, video, font).",
    { projectId: z.string() },
    async (args) => ({
      assets: await q.listAssets(actor, z.string().parse(args.projectId)),
    }),
  );

  // ── Speech (text-to-speech) ──────────────────────────────────────────────

  tool(
    server,
    'tts_status',
    'Shows the speech provider in use (local GGUF engine or TTS endpoint), whether it is ready, the model, engine, language, voice, and the voice presets with their availability.',
    {},
    async () => c.speechStatus(),
  );

  tool(
    server,
    'tts_speak',
    'Turns text into speech and stores it as a generated audio asset of the project. Returns the assetId for tts_attach; set returnAudio to also get the audio inline.',
    {
      projectId: z.string(),
      text: z.string().min(1).max(MAX_SPEECH_CHARS),
      ...voiceControls,
      returnAudio: z.boolean().optional(),
    },
    async (args) => {
      const result = await c.synthesizeSpeech(
        actor,
        {
          projectId: z.string().parse(args.projectId),
          text: z.string().parse(args.text),
          ...(args.voice !== undefined ? { voice: z.string().parse(args.voice) } : {}),
          ...(args.speed !== undefined ? { speed: z.number().parse(args.speed) } : {}),
          ...(args.language !== undefined ? { language: z.string().parse(args.language) } : {}),
        },
        AbortSignal.timeout(10 * 60_000),
      );
      if (result.isErr()) throw result.error;
      const speech = result.value;
      const response: Record<string, unknown> = {
        ...speech,
        // Timing for the client: seconds now, frames once placed on a scene.
        durationSeconds: speech.durationMs == null ? null : speech.durationMs / 1000,
        contentUrl: `/api/assets/${speech.assetId}/content`,
      };
      if (args.returnAudio) {
        const { bytes, mimeType } = await q.getAssetContent(actor, speech.assetId);
        return {
          content: [
            ...text({ ...response, audio: { bytes: bytes.byteLength, mimeType } }).content,
            audioContent(bytes, mimeType),
          ],
        };
      }
      return response;
    },
  );

  tool(
    server,
    'tts_attach',
    'Attaches an audio asset (uploaded sound or speech from tts_speak) to a scene as a clip on its audio track. The clip length matches the recording; without startFrame it is placed after the last clip.',
    {
      sceneId: z.string(),
      assetId: z.string(),
      trackId: z.string().optional(),
      startFrame: z.number().int().min(0).optional(),
      volume: z.number().int().min(0).max(100).optional(),
    },
    async (args) => {
      const result = await c.attachAudioToScene(actor, {
        sceneId: z.string().parse(args.sceneId),
        assetId: z.string().parse(args.assetId),
        ...(args.trackId !== undefined ? { trackId: z.string().parse(args.trackId) } : {}),
        ...(args.startFrame !== undefined
          ? { startFrame: z.number().int().min(0).parse(args.startFrame) }
          : {}),
        ...(args.volume !== undefined ? { volume: z.number().int().parse(args.volume) } : {}),
      });
      if (result.isErr()) throw result.error;
      return { ...result.value, assetId: z.string().parse(args.assetId), attached: true };
    },
  );

  tool(
    server,
    'tts_speak_in_scene',
    'Turns text into speech and attaches it to the scene in one step: a clip on the audio track whose length matches the recording. Without startFrame the clip goes after the last clip on the track. Returns the itemId and assetId.',
    {
      sceneId: z.string(),
      text: z.string().min(1).max(MAX_SPEECH_CHARS),
      trackId: z.string().optional(),
      startFrame: z.number().int().min(0).optional(),
      ...voiceControls,
    },
    async (args) => {
      const result = await c.speakInScene(
        actor,
        {
          sceneId: z.string().parse(args.sceneId),
          text: z.string().parse(args.text),
          ...(args.trackId !== undefined ? { trackId: z.string().parse(args.trackId) } : {}),
          ...(args.startFrame !== undefined
            ? { startFrame: z.number().int().min(0).parse(args.startFrame) }
            : {}),
          ...(args.voice !== undefined ? { voice: z.string().parse(args.voice) } : {}),
          ...(args.speed !== undefined ? { speed: z.number().parse(args.speed) } : {}),
          ...(args.language !== undefined ? { language: z.string().parse(args.language) } : {}),
        },
        AbortSignal.timeout(10 * 60_000),
      );
      if (result.isErr()) throw result.error;
      const seconds = result.value.durationMs == null ? null : result.value.durationMs / 1000;
      return { ...result.value, durationSeconds: seconds, attached: true };
    },
  );

  tool(
    server,
    'get_asset_audio',
    'Returns the raw audio of an audio asset (generated speech or an upload) as an inline audio block, with its metadata as text.',
    { assetId: z.string() },
    async (args) => {
      const assetId = z.string().parse(args.assetId);
      const { bytes, mimeType } = await q.getAssetContent(actor, assetId);
      return {
        content: [
          ...text({ assetId, mimeType, bytes: bytes.byteLength }).content,
          audioContent(bytes, mimeType),
        ],
      };
    },
  );

  // Editing, asset, render, job-control and authored-code tools.
  registerStudioTools(server, container, actor);

  return server;
};
