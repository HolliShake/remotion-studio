import { z } from 'zod';
import { BadRequestError, DomainError, NotFoundError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import { err, ok } from 'neverthrow';
import type { CommandResult } from '@/shared/result';
import type { JobQueue } from '@/server/jobs/queue';
import type { ProjectRepository, FileWorkspace } from '@/modules/projects/application/ports';
import type { AgentRuntime } from '@/modules/agent/application/ports';
import type { CreateSceneCommand } from '@/modules/scenes/application/commands';
import type { CreateTrackItemCommand } from '@/modules/timeline/application/commands';
import type { SceneRepository } from '@/modules/scenes/application/ports';
import { getSceneTimeline, type TimelineQueriesDeps } from '@/modules/timeline/application/queries';
import type { TrackRepository } from '@/modules/timeline/application/ports';

/** Hard caps so one runaway plan cannot fill the database or the worker. */
export const AUTOPILOT_MAX_SCENES = 12;
export const AUTOPILOT_MAX_ITEMS_PER_SCENE = 10;
export const AUTOPILOT_MAX_ITEM_FRAMES = 30 * 60 * 10; // ten minutes at 30fps

/** The plan JSON the single agent returns for the whole project. */
const PlanSchema = z.object({
  scenes: z
    .array(
      z.object({
        title: z.string().min(1).max(80),
        description: z.string().max(500).optional(),
        durationInFrames: z.number().int().min(30).max(6000),
        items: z
          .array(
            z.object({
              trackType: z.enum(['video', 'audio']),
              prompt: z.string().min(1).max(2000),
              startFrame: z.number().int().min(0),
              durationInFrames: z.number().int().min(15).max(9000),
            }),
          )
          .max(AUTOPILOT_MAX_ITEMS_PER_SCENE),
      }),
    )
    .min(1)
    .max(AUTOPILOT_MAX_SCENES),
  /** Free-form notes the agent appends to memory.md. */
  memoryNotes: z.string().max(4000).optional(),
});

export type AutopilotPlan = z.infer<typeof PlanSchema>;

export type AutopilotDeps = {
  projects: ProjectRepository;
  scenes: SceneRepository;
  tracks: TrackRepository;
  items: TimelineQueriesDeps['items'];
  workspace: FileWorkspace;
  queue: JobQueue;
  createScene: (actor: Actor, cmd: CreateSceneCommand) => Promise<CommandResult<unknown>>;
  createTrackItem: (
    actor: Actor,
    cmd: CreateTrackItemCommand,
  ) => Promise<CommandResult<{ itemId: string }>>;
  /** Resolves the owner's agent runtime (Copilot or custom provider). */
  resolveRuntime: (userId: string) => Promise<AgentRuntime>;
};

export const queueProjectAutopilot =
  (deps: { projects: ProjectRepository; queue: JobQueue }) =>
  async (actor: Actor, cmd: { projectId: string }): Promise<CommandResult<{ jobId: string }>> => {
    const project = await deps.projects.findByIdForUser(actor, cmd.projectId);
    if (!project) return err(new NotFoundError('project'));
    if (!project.prompt || project.prompt.trim().length === 0) {
      return err(
        new BadRequestError(
          'Write the project prompt first — the agent plans every scene from it.',
        ),
      );
    }
    const { jobId } = await deps.queue.enqueue({
      projectId: project.id,
      kind: 'autopilot',
      payload: {},
    });
    return ok({ jobId });
  };

const buildPlanningPrompt = (input: {
  projectPrompt: string;
  memory: string | null;
  existingScenes: { title: string; description: string | null }[];
}): string =>
  [
    'You are the planning agent of a Remotion video studio.',
    'Plan the ENTIRE project from the user prompt below: every scene and every track item.',
    '',
    'Existing scenes (plan only what is missing — do not duplicate):',
    input.existingScenes.length > 0
      ? input.existingScenes
          .map((s) => `- ${s.title}${s.description ? `: ${s.description}` : ''}`)
          .join('\n')
      : '(none yet)',
    '',
    'Project memory (memory.md, learnings from previous runs):',
    input.memory?.trim() || '(empty)',
    '',
    'User project prompt:',
    input.projectPrompt,
    '',
    'Respond with ONLY a JSON object, no markdown fences, matching exactly:',
    JSON.stringify(
      {
        scenes: [
          {
            title: 'Scene title',
            description: 'One sentence about the scene (optional)',
            durationInFrames: 300,
            items: [
              {
                trackType: 'video',
                prompt: 'What this clip shows. Mention styles, colors, text, motion.',
                startFrame: 0,
                durationInFrames: 150,
              },
            ],
          },
        ],
        memoryNotes: 'Short notes for future runs: style decisions, palette, voice, naming.',
      },
      null,
      0,
    ),
    '',
    `Rules: at most ${AUTOPILOT_MAX_SCENES} scenes and ${AUTOPILOT_MAX_ITEMS_PER_SCENE} items per scene;`,
    'video items first at startFrame 0 on the video track, audio items (voice-over/music) on the audio track;',
    'items on one track must not overlap; durations are in frames (30 fps).',
  ].join('\n');

/** Extracts the first JSON object in a response (models sometimes add prose). */
export const parsePlan = (raw: string): AutopilotPlan => {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new BadRequestError(
      'The planning agent returned no plan. Try again or pick another model.',
    );
  }
  const json = raw.slice(start, end + 1);
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new BadRequestError(
      'The planning agent returned invalid JSON. Try again or pick another model.',
    );
  }
  const plan = PlanSchema.safeParse(value);
  if (!plan.success) {
    throw new BadRequestError(
      `The plan was malformed: ${plan.error.issues[0]?.message ?? 'validation failed'}. Try again.`,
    );
  }
  return plan.data;
};

/**
 * One agent, one project prompt: plan every scene, create them with their
 * track items, queue a generation job per prompt item, and append what it
 * learned to memory.md.
 */
export const runProjectAutopilot = (deps: AutopilotDeps) => {
  const execute = async (
    actor: Actor,
    projectId: string,
    emit: (data: { type: string } & Record<string, unknown>) => Promise<void> | void,
    signal: AbortSignal,
  ): Promise<CommandResult<void>> => {
    const project = await deps.projects.findByIdForUser(actor, projectId);
    if (!project) return err(new NotFoundError('project'));

    const existing = await deps.scenes.listByProjectForUser(actor, projectId);
    const memory = await deps.workspace.readMemoryFile(project.projectAbsPath);
    emit({ type: 'autopilot-status', message: 'Planning scenes from the project prompt…' });

    const runtime = await deps.resolveRuntime(actor.userId);
    const prompt = buildPlanningPrompt({
      projectPrompt: project.prompt ?? '',
      memory,
      existingScenes: existing.map((s) => ({ title: s.title, description: s.description })),
    });

    let planText = '';
    for await (const event of runtime.run(
      {
        systemPrompt:
          'You plan Remotion video projects. You always answer with a single JSON object and nothing else.',
        userPrompt: prompt,
        prompt,
        tools: [],
        maxTurns: 2,
        responseMode: 'complete',
      },
      signal,
    )) {
      if (event.type === 'status') planText += event.message;
    }
    if (planText.trim().length === 0) {
      return err(new BadRequestError('The planning agent returned an empty plan. Try again.'));
    }

    const plan = parsePlan(planText);
    emit({
      type: 'autopilot-plan',
      message: `Plan ready: ${plan.scenes.length} scene(s), ${plan.scenes.reduce((n, s) => n + s.items.length, 0)} item(s).`,
    });

    // Execute the plan deterministically: scene, tracks, items, jobs.
    const queuedJobIds: string[] = [];
    for (const scenePlan of plan.scenes) {
      const created = await deps.createScene(actor, {
        projectId,
        title: scenePlan.title,
        description: scenePlan.description ?? null,
        durationInFrames: Math.min(scenePlan.durationInFrames, 6000),
      });
      if (created.isErr()) return err(created.error);
      const sceneId = (created.value as { id: string }).id;
      const timeline = await getSceneTimeline({ tracks: deps.tracks, items: deps.items })(
        actor,
        sceneId,
      );
      for (const itemPlan of scenePlan.items) {
        const track = timeline.tracks.find((t) => t.type === itemPlan.trackType);
        if (!track) continue;
        const item = await deps.createTrackItem(actor, {
          trackId: track.id,
          source: 'prompt',
          prompt: itemPlan.prompt,
          startFrame: itemPlan.startFrame,
          durationInFrames: Math.min(itemPlan.durationInFrames, AUTOPILOT_MAX_ITEM_FRAMES),
        });
        if (item.isErr()) continue; // overlap or cap: skip, keep the rest
        const { jobId } = await deps.queue.enqueue({
          projectId,
          kind: 'agent',
          payload: { itemId: item.value.itemId },
        });
        queuedJobIds.push(jobId);
      }
      emit({
        type: 'autopilot-scene',
        message: `Scene "${scenePlan.title}" created.`,
        sceneId,
      });
    }

    // memory.md: agent notes + what actually runs now.
    const stamp = new Date().toISOString();
    const memorySection = [
      `## ${stamp} — autopilot run`,
      plan.memoryNotes?.trim() ?? '(no notes)',
      `Planned ${plan.scenes.length} scene(s); queued ${queuedJobIds.length} generation job(s).`,
      '',
    ].join('\n');
    const nextMemory = [
      '# Project memory',
      memory?.trim() ? memory.trim() : 'Notes the planning agent keeps between runs.',
      '',
      memorySection,
    ].join('\n');
    await deps.workspace.writeMemoryFile(project.projectAbsPath, nextMemory);

    emit({
      type: 'autopilot-done',
      message: `Autopilot finished: ${queuedJobIds.length} generation job(s) queued.`,
    });
    return ok();
  };

  return { execute };
};
