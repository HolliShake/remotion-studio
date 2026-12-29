import {
  AGENT_SYSTEM_PROMPT,
  MAX_AGENT_TURNS,
  MAX_REPAIR_ATTEMPTS,
  ITEM_ENTRY_FILE,
} from '../domain/agent';
import type {
  AgentRuntime,
  SceneContextLoader,
  StillRenderer,
  TypeChecker,
  AgentStreamEvent,
} from './ports';
import { buildAgentTools, buildUserPrompt } from './tools';
import type { FileWorkspace } from '@/modules/projects/application/ports';
import type { TimelineService } from '@/modules/timeline/application/ports';
import { TrackItem } from '@/modules/timeline/domain/track-item';
import { JobCancelledError } from '@/server/jobs/cancelled';
import { env } from '@/env';
import { isAuthorizationFailure } from './runtime-errors';
import { fingerprint, type CheckpointStore } from '@/server/jobs/checkpoints';
import { NonRetryableJobError } from '@/server/jobs/non-retryable';

/** Keeps runaway compiler/render output from inflating every later prompt. */
const MAX_FEEDBACK_CHARS = 4000;

interface AgentCheckpoint {
  brief: string;
  /** Hash of the item folder after a finished model run; null while running. */
  files: string | null;
}

export type JobEmit = (data: { type: string } & Record<string, unknown>) => Promise<void>;

export interface GenerationJobContext {
  jobId: string;
  itemId: string;
  projectId: string;
  signal: AbortSignal;
  isCancelled(): Promise<boolean>;
  emit: JobEmit;
}

export interface OrchestratorDeps {
  contextLoader: SceneContextLoader;
  workspace: FileWorkspace;
  typeChecker: TypeChecker;
  stillRenderer: StillRenderer;
  timeline: TimelineService;
  /** Saves the item state without an actor; ownership is rechecked here. */
  saveItemState: (item: TrackItem['snapshot']) => Promise<void>;
  /** Creates the runtime for the project owner (their Copilot connection). */
  createAgentRuntime: (userId: string) => AgentRuntime | Promise<AgentRuntime>;
  /** Enables resume without repeating model calls; optional. */
  checkpoints?: CheckpointStore;
}

const assertNotCancelled = async (ctx: GenerationJobContext): Promise<void> => {
  if (ctx.signal.aborted || (await ctx.isCancelled())) {
    throw new JobCancelledError();
  }
};

export const storageWriteFailure = (error: unknown): Error | null => {
  if (!error || typeof error !== 'object') return null;
  const systemError = error as NodeJS.ErrnoException;
  if (systemError.code === 'EDQUOT' || systemError.errno === -122) {
    return new Error(
      'Still validation could not write because the filesystem quota was exceeded. Free workspace/cache storage, then retry.',
      { cause: error },
    );
  }
  if (systemError.code === 'ENOSPC' || systemError.errno === -28) {
    return new Error(
      'Still validation could not write because the filesystem is out of space. Free storage, then retry.',
      { cause: error },
    );
  }
  return null;
};

/**
 * One writing job per item: build context, run the model loop with safe
 * tools, typecheck and render a still, repair up to 3 times, then compile
 * the timeline, commit to the project's git repository and mark the item
 * ready. On failure the last commit is restored.
 */
export const runAgentGenerationJob =
  (deps: OrchestratorDeps) =>
  async (ctx: GenerationJobContext): Promise<void> => {
    const context = await deps.contextLoader.loadByItem(ctx.itemId);
    // Worker jobs recheck ownership when the job runs, not only when queued.
    if (!context || context.projectId !== ctx.projectId) {
      throw new Error('The track item no longer exists in this project.');
    }

    await assertNotCancelled(ctx);
    // A retried job continues: show the clip as generating again.
    if (context.item.status !== 'generating') {
      await deps.saveItemState(TrackItem.from(context.item).markGenerating().snapshot);
    }
    const runtime = await deps.createAgentRuntime(context.userId);
    await ctx.emit({ type: 'status', status: 'running', runtime: runtime.name });

    const scope = { sceneId: context.scene.id, itemId: context.item.id };
    const narrate = (message: string): Promise<void> =>
      ctx.emit({ type: 'agent-message', message, ...scope });

    // Self-repair before any work: a scene whose sources are missing on
    // disk (deleted, partial restore, crashed scaffold) is restored from
    // git or re-scaffolded, so typecheck/still validation never hits raw
    // filesystem errors for a scene the database still knows about.
    if (
      (await deps.workspace.ensureSceneSources(context.projectAbsPath, context.scene)) ===
      'restored'
    ) {
      await narrate(
        "The scene's source folder was missing on disk — I restored it from the project's git history (or re-scaffolded it) before generating.",
      );
    }

    /**
     * Times and logs one orchestrator-level command (typecheck, still
     * render, timeline compile, git) for the verbose activity feed.
     */
    const command = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      const startedAt = Date.now();
      try {
        const result = await fn();
        await ctx.emit({
          type: 'command',
          command: name,
          durationMs: Date.now() - startedAt,
          ok: true,
          ...scope,
        });
        return result;
      } catch (error) {
        await ctx.emit({
          type: 'command',
          command: name,
          durationMs: Date.now() - startedAt,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          ...scope,
        });
        throw error;
      }
    };

    const tools = buildAgentTools({
      workspace: deps.workspace,
      typeChecker: deps.typeChecker,
      stillRenderer: deps.stillRenderer,
      context,
      onCommand: async (event) => {
        await ctx.emit({ type: 'command', ...event, ...scope });
      },
    });

    /**
     * File-relevant arguments of a tool call, extracted so the activity feed
     * can narrate "Editing index.tsx" instead of a raw JSON blob.
     */
    const toolArgs = (input: unknown): Record<string, unknown> => {
      const args = (input ?? {}) as Record<string, unknown>;
      const summary: Record<string, unknown> = {};
      for (const key of ['path', 'pattern', 'from', 'to']) {
        if (typeof args[key] === 'string') summary[key] = args[key];
      }
      return summary;
    };

    const forwardEvent = async (event: AgentStreamEvent): Promise<void> => {
      if (event.type === 'status') {
        await ctx.emit({ type: 'agent-message', message: event.message, ...scope });
      } else {
        await ctx.emit({
          type: 'agent-tool',
          tool: event.tool,
          ...toolArgs(event.input),
          input: event.input === undefined ? null : JSON.stringify(event.input)?.slice(0, 400),
          error: event.error,
          ...scope,
        });
      }
    };

    let userPrompt = buildUserPrompt(context);

    // Everything that changes what the model would write.
    const brief = fingerprint([
      context.item.prompt,
      context.effects,
      context.item.durationInFrames,
      context.scene.width,
      context.scene.height,
      context.scene.fps,
      context.mentionedAssets.map((a) => a.id),
    ]);
    const hashItemFiles = async (): Promise<string> => {
      const { projectAbsPath, scene, item } = context;
      const files = (await deps.workspace.listSceneFiles(projectAbsPath, scene.slug)).filter((f) =>
        f.includes(`items/${item.id}/`),
      );
      const contents = await Promise.all(
        files.map(async (f) => [
          f,
          await deps.workspace.readSceneFile(projectAbsPath, scene.slug, f).catch(() => null),
        ]),
      );
      return fingerprint(contents);
    };
    const saved = await deps.checkpoints?.load<AgentCheckpoint>(ctx.jobId);
    const sameBrief = saved?.brief === brief;
    // Reuse finished code only when it is byte-for-byte what that run left.
    let reuseSavedCode = sameBrief && !!saved.files && saved.files === (await hashItemFiles());
    if (sameBrief && !reuseSavedCode) {
      userPrompt = repairPrompt(
        userPrompt,
        `An earlier run of this job was interrupted. If src/items/${context.item.id}/ already has files, read them and fix or finish them instead of rewriting from scratch.`,
      );
    }
    let authorizationRejected = false;
    let attempt = 0;
    let typecheckOk = false;
    let lastError = '';

    while (attempt < MAX_REPAIR_ATTEMPTS && !typecheckOk) {
      await assertNotCancelled(ctx);
      if (reuseSavedCode) {
        // Resumed job: validate what is already written before spending tokens.
        reuseSavedCode = false;
        await narrate('Resuming: the clip code is already written, validating it first.');
      } else {
        attempt += 1;
        await ctx.emit({ type: 'repair-attempt', attempt, max: MAX_REPAIR_ATTEMPTS });
        await narrate(
          attempt === 1
            ? "Let me build this clip from the brief. I'll write the component, then typecheck it."
            : `That attempt didn't hold up — going back in to fix it (try ${attempt} of ${MAX_REPAIR_ATTEMPTS}).`,
        );

        await deps.checkpoints?.save(ctx.jobId, { brief, files: null });
        try {
          for await (const event of runtime.run(
            {
              systemPrompt: AGENT_SYSTEM_PROMPT,
              userPrompt,
              prompt: context.item.prompt ?? '',
              tools,
              maxTurns: MAX_AGENT_TURNS,
            },
            ctx.signal,
          )) {
            await forwardEvent(event);
          }
        } catch (error) {
          if (error instanceof JobCancelledError) throw error;
          const authorizationFailure = isAuthorizationFailure(error);
          lastError = authorizationFailure
            ? runtime.name === 'copilot'
              ? 'GitHub Copilot rejected the account token. Sign out and back in to refresh it, then retry generation.'
              : 'The AI provider rejected its saved credential. Update the key in AI settings, then retry generation.'
            : error instanceof Error
              ? error.message
              : String(error);
          await ctx.emit({ type: 'agent-error', attempt, error: lastError });
          if (ctx.signal.aborted) throw new JobCancelledError();
          if (authorizationFailure) {
            authorizationRejected = true;
            break;
          }
          userPrompt = repairPrompt(userPrompt, `The model loop failed: ${lastError}`);
          continue;
        }
        if (deps.checkpoints) {
          await deps.checkpoints.save(ctx.jobId, { brief, files: await hashItemFiles() });
        }
      }

      await assertNotCancelled(ctx);
      if (
        !(await deps.workspace.itemEntryFileExists(
          context.projectAbsPath,
          context.scene.slug,
          context.item.id,
        ))
      ) {
        lastError = `The required item component src/items/${context.item.id}/${ITEM_ENTRY_FILE} was not created.`;
        await ctx.emit({ type: 'agent-error', attempt, error: lastError, ...scope });
        await narrate(
          'The item component is missing — I need to create it before validating the clip.',
        );
        userPrompt = repairPrompt(
          userPrompt,
          `Create src/items/${context.item.id}/${ITEM_ENTRY_FILE} using write_file, then finish the component.`,
        );
        continue;
      }

      const typecheck = await command(`tsc --noEmit scenes/${context.scene.slug}/src`, () =>
        deps.typeChecker.checkScene(context.projectAbsPath, context.scene.slug),
      );
      await ctx.emit({
        type: 'typecheck',
        ok: typecheck.ok,
        // All errors, untruncated — the activity feed shows them verbatim.
        errors: typecheck.errors,
        ...scope,
      });
      if (!typecheck.ok) {
        await narrate(
          `The compiler isn't happy — ${typecheck.errors.length} error(s) to fix in ${ITEM_ENTRY_FILE}.`,
        );
      }

      if (typecheck.ok) {
        if (!env.SCENE_STILL_VALIDATION) {
          // Deployments without a headless browser validate by typecheck only.
          typecheckOk = true;
        } else {
          // Render a still: a broken scene cannot become ready.
          try {
            // Sample the entrance, middle and exit: interpolation mistakes
            // often only throw near the edges of a clip.
            const { startFrame, durationInFrames } = context.item;
            const frames = new Set(
              [0.1, 0.5, 0.9].map((at) => startFrame + Math.floor(durationInFrames * at)),
            );
            for (const frame of frames) {
              await command(`remotion still scenes/${context.scene.slug} --frame=${frame}`, () =>
                deps.stillRenderer.renderStill({
                  projectAbsPath: context.projectAbsPath,
                  sceneSlug: context.scene.slug,
                  sceneId: context.scene.id,
                  frame,
                }),
              );
            }
            typecheckOk = true;
          } catch (error) {
            const writeFailure = storageWriteFailure(error);
            lastError =
              writeFailure?.message ?? (error instanceof Error ? error.message : String(error));
            if (writeFailure) {
              await ctx.emit({
                type: 'validation-warning',
                message:
                  'Typecheck passed; still-render validation was skipped because storage is limited.',
                error: lastError,
              });
              typecheckOk = true;
              break;
            }
            await ctx.emit({ type: 'still-error', attempt, error: lastError });
            await narrate(
              'The preview frame did not render — adjusting the component and trying again.',
            );
            userPrompt = repairPrompt(
              userPrompt,
              `The scene fails to render: ${lastError}. Fix the item component (${ITEM_ENTRY_FILE}).`,
            );
          }
        }
      } else {
        lastError = typecheck.errors
          .map((e) => `${e.file}:${e.line} ${e.message}`)
          .slice(0, 25)
          .join('\n');
        userPrompt = repairPrompt(
          userPrompt,
          `The scene does not compile:\n${lastError}\nFix src/items/${context.item.id}/${ITEM_ENTRY_FILE}.`,
        );
      }
    }

    if (!typecheckOk) {
      // On failure, roll back THIS item's folder only — a project-wide
      // restore would wipe sibling items' uncommitted components.
      await command(`git restore scenes/${context.scene.slug}/src/items/${context.item.id}`, () =>
        deps.workspace.restoreItemSnapshot(
          context.projectAbsPath,
          context.scene.slug,
          context.item.id,
        ),
      );
      await deps.saveItemState(TrackItem.from(context.item).markFailed().snapshot);
      await deps.checkpoints?.clear(ctx.jobId);
      const failure = `Generation failed after ${attempt} attempt${attempt === 1 ? '' : 's'}: ${lastError}`;
      // A rejected credential cannot succeed on an automatic retry.
      throw authorizationRejected ? new NonRetryableJobError(failure) : new Error(failure);
    }

    await command(`timeline compile scene=${context.scene.slug}`, () =>
      deps.timeline.compile(context.scene.id),
    );
    await narrate('The clip typechecks and renders — adding it to the timeline.');
    await command(`git commit "agent: item ${context.item.id} generated"`, () =>
      deps.workspace.commitSnapshot(
        context.projectAbsPath,
        `agent: item ${context.item.id} generated by ${runtime.name}`,
      ),
    );
    // Defense in depth: an item only becomes `ready` when its component is
    // really on disk after the commit — otherwise the timeline would render
    // a misleading "Ready" placeholder for a clip that has no code.
    if (
      !(await deps.workspace.itemEntryFileExists(
        context.projectAbsPath,
        context.scene.slug,
        context.item.id,
      ))
    ) {
      await deps.saveItemState(TrackItem.from(context.item).markFailed().snapshot);
      throw new Error(
        `The item component src/items/${context.item.id}/${ITEM_ENTRY_FILE} disappeared after committing — the item was not marked ready.`,
      );
    }
    await deps.saveItemState(TrackItem.from(context.item).markReady().snapshot);
    await deps.checkpoints?.clear(ctx.jobId);
    await ctx.emit({ type: 'status', status: 'succeeded' });
  };

const repairPrompt = (previous: string, feedback: string): string =>
  `${previous}\n\n---\nPrevious attempt review:\n${feedback.slice(0, MAX_FEEDBACK_CHARS)}`;
