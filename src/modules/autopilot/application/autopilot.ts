import { z } from 'zod';
import { BadRequestError, NotFoundError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import { err, ok } from 'neverthrow';
import type { CommandResult } from '@/shared/result';
import type { JobQueue } from '@/server/jobs/queue';
import type { ProjectRepository, FileWorkspace } from '@/modules/projects/application/ports';
import type { AgentRuntime } from '@/modules/agent/application/ports';
import type { CreateSceneCommand } from '@/modules/scenes/application/commands';
import type { UpdateSceneCommand } from '@/modules/scenes/application/commands';
import type { CreateTrackItemCommand } from '@/modules/timeline/application/commands';
import type { SceneRepository } from '@/modules/scenes/application/ports';
import { getSceneTimeline, type TimelineQueriesDeps } from '@/modules/timeline/application/queries';
import type { TrackRepository } from '@/modules/timeline/application/ports';
import { MAX_DURATION_FRAMES } from '@/modules/scenes/domain/scene';
import {
  isSubstantiveItemBrief,
  ITEM_BRIEF_REJECTION,
  STUDIO_FULL_GUIDE,
} from '@/shared/studio-guide';
import type { CheckpointStore } from '@/server/jobs/checkpoints';
import { JobCancelledError } from '@/server/jobs/cancelled';

/** Hard caps so one runaway plan cannot fill the database or the worker. */
export const AUTOPILOT_MAX_SCENES = 12;
export const AUTOPILOT_MAX_ITEMS_PER_SCENE = 10;
export const AUTOPILOT_MAX_ITEM_FRAMES = 30 * 60 * 10; // ten minutes at 30fps

/** The project's single final scene: holds every scene as a scene-reference
 *  clip in order, so it is the final renderable output of the whole project. */
export const FINAL_SCENE_TITLE = 'Final Cut';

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
              /** A full creative brief — bare labels are rejected. */
              prompt: z
                .string()
                .min(1)
                .max(2000)
                .refine(isSubstantiveItemBrief, {
                  message: `item prompt is a bare label, not a brief — ${ITEM_BRIEF_REJECTION}`,
                }),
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
  /** Keeps the final-cut scene's length in sync with the scenes it holds. */
  updateScene: (actor: Actor, cmd: UpdateSceneCommand) => Promise<CommandResult<unknown>>;
  /** Clears the final-cut track before it is re-assembled. */
  deleteTrackItem: (actor: Actor, cmd: { itemId: string }) => Promise<CommandResult<void>>;
  createTrackItem: (
    actor: Actor,
    cmd: CreateTrackItemCommand,
  ) => Promise<CommandResult<{ itemId: string }>>;
  /** Resolves the owner's agent runtime (Copilot or custom provider). */
  resolveRuntime: (userId: string) => Promise<AgentRuntime>;
  /** Lets an interrupted run continue its plan instead of planning again. */
  checkpoints?: CheckpointStore;
};

/** Progress of one autopilot job: the paid-for plan and what already exists. */
interface AutopilotCheckpoint {
  plan: AutopilotPlan;
  scenes: Record<
    string,
    { sceneId: string; done?: boolean; items: Record<string, { itemId: string; jobId?: string }> }
  >;
}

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
    'Plan the ENTIRE project from the user prompt below: every scene and every track item of both tracks.',
    'Think like a showrunner: a coherent narrative arc (opening hook → body beats → closing), one visual style (palette, typography, motion rhythm) shared by every scene.',
    '',
    STUDIO_FULL_GUIDE,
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
                prompt:
                  'Full creative brief for this clip: subject and on-screen text verbatim, style and palette, typography, motion beats with timing, how it enters and exits.',
                startFrame: 0,
                durationInFrames: 150,
              },
              {
                trackType: 'audio',
                prompt:
                  'Voice-over script verbatim, or music description: mood, instruments, pacing, swells and fades with timing.',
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
    'Rules:',
    `1. At most ${AUTOPILOT_MAX_SCENES} scenes and ${AUTOPILOT_MAX_ITEMS_PER_SCENE} items per scene.`,
    '2. Every scene MUST have video items that tile its full duration: start at frame 0, back to back, ending exactly at the scene duration — no gaps, no overlaps.',
    '3. Every scene SHOULD also have audio items on the audio track (voice-over and/or music) — a silent scene needs a reason.',
    '4. Video and audio items may describe different lengths; audio may run under the whole scene while the video cuts between clips.',
    '5. Durations are in frames at 30 fps (300 frames = 10 seconds). Keep scenes between 90 and 1800 frames.',
    '6. Do NOT plan a final/summary scene — the studio assembles the final renderable output automatically from your scenes.',
    '7. Do NOT plan tracks — every scene already has exactly one video and one audio track; your items are placed on them by trackType.',
    '8. Every item prompt MUST be a complete creative brief (see "Track-item prompts are creative briefs" above) — plans containing bare labels like "Intro" or "Music" are REJECTED and the whole run fails. Write each brief as if the clip\'s designer will never see anything else.',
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
 * Assembles the project's single final-cut scene: one video track holding a
 * scene-reference clip for EVERY scene of the project, back to back in
 * order — the final renderable output. Safe to call on every run: the
 * final-cut track is rebuilt from scratch (existing clips removed first),
 * the scene's duration follows the total, and a failure here never aborts
 * the autopilot run.
 */
const assembleFinalCut = async (
  deps: AutopilotDeps,
  actor: Actor,
  projectId: string,
  emit: (data: { type: string } & Record<string, unknown>) => Promise<void> | void,
): Promise<{ message: string; sceneId: string | null }> => {
  const all = await deps.scenes.listByProjectForUser(actor, projectId);
  const master = all.find((s) => s.title === FINAL_SCENE_TITLE);
  const contentScenes = all.filter((s) => s.title !== FINAL_SCENE_TITLE);
  if (contentScenes.length === 0) {
    return { message: '', sceneId: master?.id ?? null };
  }

  const totalFrames = Math.min(
    MAX_DURATION_FRAMES,
    contentScenes.reduce((sum, s) => sum + s.durationInFrames, 0),
  );

  let masterId: string;
  if (master) {
    masterId = master.id;
    if (master.durationInFrames !== totalFrames) {
      const patched = await deps.updateScene(actor, {
        sceneId: master.id,
        durationInFrames: totalFrames,
      });
      if (patched.isErr()) {
        emit({
          type: 'autopilot-scene-failed',
          message: `The final cut's length could not be updated: ${patched.error.message}.`,
        });
      }
    }
  } else {
    const created = await deps.createScene(actor, {
      projectId,
      title: FINAL_SCENE_TITLE,
      description: 'Final renderable output — every scene of the project assembled in order.',
      durationInFrames: totalFrames,
    });
    if (created.isErr()) {
      return {
        message: `The final cut scene could not be created: ${created.error.message}.`,
        sceneId: null,
      };
    }
    masterId = (created.value as { id: string }).id;
  }

  const timeline = await getSceneTimeline({
    tracks: deps.tracks,
    items: deps.items,
    scenes: deps.scenes,
  })(actor, masterId);
  const videoTrack = timeline.tracks.find((t) => t.type === 'video');
  if (!videoTrack) {
    return { message: 'The final cut has no video track.', sceneId: masterId };
  }

  // Rebuild from scratch: remove the previous final-cut clips first.
  for (const previous of videoTrack.items) {
    const removed = await deps.deleteTrackItem(actor, { itemId: previous.id });
    if (removed.isErr()) {
      emit({
        type: 'autopilot-scene-failed',
        message: `A previous final-cut clip could not be removed: ${removed.error.message}.`,
      });
    }
  }

  let cursor = 0;
  const skipped: string[] = [];
  for (const scene of contentScenes) {
    const item = await deps.createTrackItem(actor, {
      trackId: videoTrack.id,
      source: 'scene',
      refSceneId: scene.id,
      startFrame: cursor,
      durationInFrames: scene.durationInFrames,
    });
    if (item.isErr()) {
      skipped.push(scene.title);
      continue; // e.g. the scene already references the final cut (cycle)
    }
    cursor += scene.durationInFrames;
  }

  const seconds = Math.round(cursor / 30);
  return {
    message:
      `Final cut assembled: ${contentScenes.length - skipped.length} of ${contentScenes.length} scene(s) in order, ` +
      `~${seconds}s total — the project's final renderable output.` +
      (skipped.length > 0 ? ` Skipped (cycle): ${skipped.join(', ')}.` : ''),
    sceneId: masterId,
  };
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
    jobId?: string,
  ): Promise<CommandResult<void>> => {
    const project = await deps.projects.findByIdForUser(actor, projectId);
    if (!project) return err(new NotFoundError('project'));

    const existing = await deps.scenes.listByProjectForUser(actor, projectId);
    const memory = await deps.workspace.readMemoryFile(project.projectAbsPath);
    emit({ type: 'autopilot-status', message: 'Planning scenes from the project prompt…' });

    let progress = jobId
      ? ((await deps.checkpoints?.load<AutopilotCheckpoint>(jobId)) ?? null)
      : null;
    const save = async (): Promise<void> => {
      if (jobId && progress) await deps.checkpoints?.save(jobId, progress);
    };
    const assertNotCancelled = (): void => {
      if (signal.aborted) throw new JobCancelledError();
    };
    if (progress) {
      emit({
        type: 'autopilot-status',
        message: 'Resuming the saved plan — no new planning call.',
      });
    } else {
      const runtime = await deps.resolveRuntime(actor.userId);
      const prompt = buildPlanningPrompt({
        projectPrompt: project.prompt ?? '',
        memory,
        // The final-cut scene is assembly, not creative content: never show it
        // to the planner as something that already exists.
        existingScenes: existing
          .filter((s) => s.title !== FINAL_SCENE_TITLE)
          .map((s) => ({ title: s.title, description: s.description })),
      });

      let planText = '';
      for await (const event of runtime.run(
        {
          systemPrompt:
            "You plan Remotion video projects. You know the studio's data model, its agents and its rules — they are stated in the task and are facts, never guesses. You always answer with a single JSON object and nothing else.",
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
      progress = { plan: parsePlan(planText), scenes: {} };
      await save();
    }
    const { plan } = progress;
    emit({
      type: 'autopilot-plan',
      message: `Plan ready: ${plan.scenes.length} scene(s), ${plan.scenes.reduce((n, s) => n + s.items.length, 0)} item(s).`,
    });

    // Execute the plan deterministically: scene, tracks, items, jobs.
    // Failsafe: one scene failing must never abort the rest — every scene
    // gets its own try/catch and the run always finishes with a summary.
    const queuedJobIds: string[] = [];
    const failedScenes: string[] = [];
    for (const [sceneIndex, scenePlan] of plan.scenes.entries()) {
      assertNotCancelled();
      let state = progress.scenes[sceneIndex];
      if (state?.done) {
        queuedJobIds.push(...Object.values(state.items).flatMap((i) => (i.jobId ? [i.jobId] : [])));
        continue;
      }
      try {
        if (!state) {
          const created = await deps.createScene(actor, {
            projectId,
            title: scenePlan.title,
            description: scenePlan.description ?? null,
            durationInFrames: Math.min(scenePlan.durationInFrames, 6000),
          });
          if (created.isErr()) {
            failedScenes.push(scenePlan.title);
            emit({
              type: 'autopilot-scene-failed',
              message: `Scene "${scenePlan.title}" could not be created: ${created.error.message}. Continuing with the remaining scenes.`,
            });
            continue;
          }
          state = { sceneId: (created.value as { id: string }).id, items: {} };
          progress.scenes[sceneIndex] = state;
          await save();
        }
        const { sceneId } = state;
        const timeline = await getSceneTimeline({
          tracks: deps.tracks,
          items: deps.items,
          scenes: deps.scenes,
        })(actor, sceneId);
        for (const [itemIndex, itemPlan] of scenePlan.items.entries()) {
          assertNotCancelled();
          let entry = state.items[itemIndex];
          if (!entry) {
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
            entry = { itemId: item.value.itemId };
            state.items[itemIndex] = entry;
            await save();
          }
          if (!entry.jobId) {
            const queued = await deps.queue.enqueue({
              projectId,
              kind: 'agent',
              payload: { itemId: entry.itemId },
            });
            entry.jobId = queued.jobId;
            await save();
          }
          queuedJobIds.push(entry.jobId);
        }
        state.done = true;
        await save();
        emit({
          type: 'autopilot-scene',
          message: `Scene "${scenePlan.title}" created.`,
          sceneId,
        });
      } catch (error) {
        if (error instanceof JobCancelledError) throw error;
        // A crashed scene must not stop the project: keep going.
        failedScenes.push(scenePlan.title);
        emit({
          type: 'autopilot-scene-failed',
          message: `Scene "${scenePlan.title}" failed: ${error instanceof Error ? error.message : String(error)}. Continuing with the remaining scenes.`,
        });
      }
    }

    // The final cut: one master scene holding every scene of the project —
    // the final renderable output. Failsafe like the scenes above: an error
    // here is reported but never aborts the run.
    let finalCutNote = '';
    try {
      const finalCut = await assembleFinalCut(deps, actor, projectId, emit);
      if (finalCut.message && finalCut.sceneId) {
        emit({
          type: 'autopilot-final',
          message: finalCut.message,
          sceneId: finalCut.sceneId,
        });
        finalCutNote = finalCut.message;
      } else if (finalCut.message) {
        emit({ type: 'autopilot-scene-failed', message: finalCut.message });
      }
    } catch (error) {
      emit({
        type: 'autopilot-scene-failed',
        message: `The final cut could not be assembled: ${error instanceof Error ? error.message : String(error)}. The scenes themselves are fine.`,
      });
    }

    // memory.md: agent notes + what actually runs now. A failure here must
    // not undo the scenes that were created.
    const stamp = new Date().toISOString();
    const memorySection = [
      `## ${stamp} — autopilot run`,
      plan.memoryNotes?.trim() ?? '(no notes)',
      `Planned ${plan.scenes.length} scene(s); queued ${queuedJobIds.length} generation job(s).`,
      ...(failedScenes.length > 0 ? [`Failed to create: ${failedScenes.join(', ')}.`] : []),
      ...(finalCutNote ? [`Final cut: ${finalCutNote}`] : []),
      '',
    ].join('\n');
    const nextMemory = [
      '# Project memory',
      memory?.trim() ? memory.trim() : 'Notes the planning agent keeps between runs.',
      '',
      memorySection,
    ].join('\n');
    try {
      await deps.workspace.writeMemoryFile(project.projectAbsPath, nextMemory);
    } catch (error) {
      emit({
        type: 'autopilot-scene-failed',
        message: `Scenes were created but memory.md could not be written: ${error instanceof Error ? error.message : String(error)}.`,
      });
    }

    emit({
      type: 'autopilot-done',
      message:
        failedScenes.length > 0
          ? `Autopilot finished with ${failedScenes.length} scene(s) skipped and ${queuedJobIds.length} generation job(s) queued.`
          : `Autopilot finished: ${queuedJobIds.length} generation job(s) queued.`,
    });
    if (jobId) await deps.checkpoints?.clear(jobId);
    return ok();
  };

  return { execute };
};
