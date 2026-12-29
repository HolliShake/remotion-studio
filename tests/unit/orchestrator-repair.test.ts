import { describe, expect, it } from 'vitest';
import {
  runAgentGenerationJob,
  type GenerationJobContext,
} from '@/modules/agent/application/orchestrator';
import type { OrchestratorDeps } from '@/modules/agent/application/orchestrator';
import type { SceneContext, AgentRuntime, AgentTask } from '@/modules/agent/application/ports';
import type { SceneEntity } from '@/modules/scenes/domain/scene';
import type { TrackItemState } from '@/modules/timeline/domain/track-item';
import { ok } from 'neverthrow';

/**
 * The orchestrator's repair loop, exercised end to end with stub deps:
 * what happens when the model never creates the entry file ("Model error:
 * The required item component … was not created."), when the model loop
 * itself throws, and when typecheck fails twice before passing.
 */

const scene: SceneEntity = {
  id: 'scene-1',
  projectId: 'project-1',
  title: 'Scene',
  description: null,
  slug: 'scene',
  position: 0,
  fps: 30,
  width: 1920,
  height: 1080,
  durationInFrames: 300,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const item: TrackItemState = {
  id: 'item-1',
  trackId: 'track-1',
  source: 'prompt',
  prompt: 'A bold neon title card',
  assetId: null,
  refSceneId: null,
  startFrame: 0,
  durationInFrames: 90,
  trimStartFrame: 0,
  volume: 100,
  effects: [],
  status: 'generating',
};

const context: SceneContext = {
  scene,
  item,
  projectAbsPath: '/tmp/studio-project-1',
  projectId: 'project-1',
  userId: 'user-1',
  trackType: 'video',
  effects: [],
  neighbors: [],
  mentionedAssets: [],
  itemAsset: null,
};

type Emitted = { type: string } & Record<string, unknown>;

const makeContext = (events: Emitted[]): GenerationJobContext => ({
  jobId: 'job-1',
  itemId: 'item-1',
  projectId: 'project-1',
  signal: new AbortController().signal,
  isCancelled: async () => false,
  emit: async (data) => {
    events.push(data);
  },
});

const makeDeps = (overrides: {
  runtime: AgentRuntime;
  entryFileExists?: () => Promise<boolean>;
  checkScene?: () => Promise<{
    ok: boolean;
    errors: { file: string; line: number; message: string }[];
  }>;
}): {
  deps: OrchestratorDeps;
  savedStates: TrackItemState[];
  restoredItems: string[];
  compiled: string[];
  committed: string[];
} => {
  const savedStates: TrackItemState[] = [];
  const restoredItems: string[] = [];
  const compiled: string[] = [];
  const committed: string[] = [];
  const deps: OrchestratorDeps = {
    contextLoader: { loadByItem: async () => context },
    workspace: {
      ensureSceneSources: async () => 'intact' as const,
      itemEntryFileExists: async () => overrides.entryFileExists?.() ?? false,
      restoreItemSnapshot: async (_abs: string, _slug: string, itemId: string) => {
        restoredItems.push(itemId);
      },
      commitSnapshot: async (_abs: string, message: string) => {
        committed.push(message);
      },
    } as unknown as OrchestratorDeps['workspace'],
    typeChecker: {
      checkScene: async () => overrides.checkScene?.() ?? { ok: true, errors: [] },
    },
    stillRenderer: {
      renderStill: async () => '/tmp/still.png',
    },
    timeline: {
      compile: async (sceneId: string) => {
        compiled.push(sceneId);
        return ok();
      },
    } as unknown as OrchestratorDeps['timeline'],
    saveItemState: async (state) => {
      savedStates.push(state);
    },
    createAgentRuntime: async () => overrides.runtime,
  };
  return { deps, savedStates, restoredItems, compiled, committed };
};

const memoryCheckpoints = () => {
  const store = new Map<string, unknown>();
  return {
    load: async <T>(id: string) => (store.get(id) as T | undefined) ?? null,
    save: async (id: string, data: unknown) => void store.set(id, data),
    clear: async (id: string) => void store.delete(id),
  };
};

describe('resuming an interrupted generation', () => {
  it('validates the already written code without calling the model again', async () => {
    let modelCalls = 0;
    const runtime: AgentRuntime = {
      name: 'stub',
      run: () => {
        modelCalls += 1;
        return (async function* () {
          yield { type: 'status', message: 'Writing.' };
        })();
      },
    };
    const { deps, savedStates } = makeDeps({ runtime, entryFileExists: async () => true });
    deps.checkpoints = memoryCheckpoints();
    deps.workspace.listSceneFiles = async () => ['items/item-1/index.tsx'];
    deps.workspace.readSceneFile = async () => 'export default () => null;';
    // First run dies after the model finished, while validating.
    deps.typeChecker.checkScene = async () => {
      throw new Error('worker killed');
    };
    await expect(runAgentGenerationJob(deps)(makeContext([]))).rejects.toThrow('worker killed');

    deps.typeChecker.checkScene = async () => ({ ok: true, errors: [] });
    await runAgentGenerationJob(deps)(makeContext([]));

    expect(modelCalls).toBe(1);
    expect(savedStates.at(-1)!.status).toBe('ready');
  });
});

describe('the generation repair loop', () => {
  it('feeds "component was not created" back to the model, 3 attempts, then fails cleanly', async () => {
    const prompts: AgentTask[] = [];
    const runtime: AgentRuntime = {
      name: 'stub',
      run: (task) => {
        prompts.push(task);
        return (async function* () {
          yield { type: 'status', message: 'Here is my plan…' };
        })();
      },
    };
    const { deps, savedStates, restoredItems, compiled, committed } = makeDeps({
      runtime,
      entryFileExists: async () => false, // the model never writes the file
    });

    const events: Emitted[] = [];
    await expect(runAgentGenerationJob(deps)(makeContext(events))).rejects.toThrow(
      /was not created/,
    );

    // Three repair attempts, each narrated and each told exactly what to do.
    expect(prompts).toHaveLength(3);
    expect(prompts[1]!.userPrompt).toContain(
      'Create src/items/item-1/index.tsx using write_file, then finish the component.',
    );
    // Attempt 3 keeps the accumulated feedback of attempts 1–2.
    expect(prompts[2]!.userPrompt.match(/Previous attempt review:/g)?.length).toBe(2);

    // The feed shows the model error per attempt plus the final failure.
    const modelErrors = events.filter(
      (event) => event.type === 'agent-error' && String(event.error).includes('was not created'),
    );
    expect(modelErrors).toHaveLength(3);

    // Clean terminal state: item failed, THIS item rolled back (scoped),
    // nothing compiled or committed.
    expect(savedStates).toHaveLength(1);
    expect(savedStates[0]!.status).toBe('failed');
    expect(restoredItems).toEqual(['item-1']);
    expect(compiled).toEqual([]);
    expect(committed).toEqual([]);
    expect(events.some((event) => event.type === 'repair-attempt' && event.attempt === 3)).toBe(
      true,
    );
    // The scoped rollback is visible in the verbose command log.
    expect(
      events.some(
        (event) =>
          event.type === 'command' && String(event.command).includes('git restore') && event.ok,
      ),
    ).toBe(true);
  });

  it('feeds model-loop crashes (API errors) back as repair feedback too', async () => {
    const prompts: AgentTask[] = [];
    const runtime: AgentRuntime = {
      name: 'stub',
      run: (task) => {
        prompts.push(task);
        return (async function* () {
          throw new Error('429 rate limited by the provider');
        })();
      },
    };
    const { deps, savedStates, restoredItems } = makeDeps({ runtime });

    const events: Emitted[] = [];
    await expect(runAgentGenerationJob(deps)(makeContext(events))).rejects.toThrow(
      /429 rate limited/,
    );

    expect(prompts).toHaveLength(3);
    expect(prompts[1]!.userPrompt).toContain('The model loop failed: 429 rate limited');
    expect(
      events.some((event) => event.type === 'agent-error' && String(event.error).includes('429')),
    ).toBe(true);
    expect(savedStates[0]!.status).toBe('failed');
    expect(restoredItems).toEqual(['item-1']);
  });

  it('recovers when the model fixes typecheck errors within the attempt budget', async () => {
    const prompts: AgentTask[] = [];
    const runtime: AgentRuntime = {
      name: 'stub',
      run: (task) => {
        prompts.push(task);
        return (async function* () {
          yield { type: 'status', message: 'Writing the component.' };
        })();
      },
    };
    let typecheckCalls = 0;
    const { deps, savedStates, compiled, committed } = makeDeps({
      runtime,
      entryFileExists: async () => true,
      checkScene: async () => {
        typecheckCalls += 1;
        return typecheckCalls < 3
          ? {
              ok: false,
              errors: [
                { file: 'items/item-1/index.tsx', line: 4, message: "Property 'x' does not exist" },
              ],
            }
          : { ok: true, errors: [] };
      },
    });

    const events: Emitted[] = [];
    await runAgentGenerationJob(deps)(makeContext(events));

    // The compiler errors were fed back verbatim and the model fixed them.
    expect(prompts).toHaveLength(3);
    expect(prompts[1]!.userPrompt).toContain("Property 'x' does not exist");
    // Success path: compiled, committed, ready.
    expect(savedStates.at(-1)!.status).toBe('ready');
    expect(compiled).toEqual(['scene-1']);
    expect(committed).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: 'status', status: 'succeeded' });
  });
});
