import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { isDomainError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import type { StudioContainer } from '@/server/container';
import {
  isSubstantiveItemBrief,
  ITEM_BRIEF_REJECTION,
  STUDIO_FULL_GUIDE,
} from '@/shared/studio-guide';
import { registerStudioTools } from './studio-mcp-tools';

/**
 * The studio's built-in MCP server: every app capability as MCP tools, so
 * external agents (Claude Desktop, Cursor, …) can drive the whole studio.
 * One server per request; the actor comes from the Bearer token.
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
        return text(await handler(args));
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

export const createStudioMcpServer = (container: StudioContainer, actor: Actor): McpServer => {
  const server = new McpServer(
    { name: 'ai-remotion-studio', version: '1.0.0' },
    {
      instructions: [
        'Drive the AI Remotion Studio with exactly the tools below — there are no others; never invent endpoints, fields or workflows.',
        'Start with studio_status. Generation and rendering are background jobs: queue them, then call wait_for_job.',
        'Before rendering call check_render_readiness. Only generate, autopilot and retry tools spend model credit.',
        '',
        STUDIO_FULL_GUIDE,
      ].join('\n'),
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
    'Adds a prompt item to a scene\'s existing video or audio track (tracks are auto-created with every scene — there is no create_track). The prompt must be a FULL creative brief, never a bare label like "Intro": video items — subject, on-screen text verbatim, style, palette, motion beats; audio items — voice-over script verbatim or music description. Without startFrame it is placed after the last item on that track. Generation is queued separately with generate_item.',
    {
      sceneId: z.string(),
      trackType: z.enum(['video', 'audio']),
      prompt: z.string().min(1).refine(isSubstantiveItemBrief, { message: ITEM_BRIEF_REJECTION }),
      startFrame: z.number().int().min(0).optional(),
      durationInFrames: z.number().int().min(15).optional(),
    },
    async (args) => {
      const sceneId = z.string().parse(args.sceneId);
      const trackType = z.enum(['video', 'audio']).parse(args.trackType);
      const prompt = z
        .string()
        .min(1)
        .refine(isSubstantiveItemBrief, { message: ITEM_BRIEF_REJECTION })
        .parse(args.prompt);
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
        prompt,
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
    "Rewrites a prompt item's prompt (what the writing agent generates for it). Like create_track_item, write a full creative brief, never a bare label.",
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

  tool(
    server,
    'generate_item',
    'Queues the writing-agent job for a prompt item (or the TTS job for an audio-asset item).',
    { itemId: z.string() },
    async (args) => {
      const result = await c.queueGenerateItem(actor, { itemId: z.string().parse(args.itemId) });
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
    "Lists a project's uploaded assets (audio, image, video, font).",
    { projectId: z.string() },
    async (args) => ({
      assets: await q.listAssets(actor, z.string().parse(args.projectId)),
    }),
  );

  registerStudioTools(server, container, actor);

  return server;
};
