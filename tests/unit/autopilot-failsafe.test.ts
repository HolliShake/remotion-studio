import { describe, expect, it, vi } from 'vitest';
import { runProjectAutopilot, type AutopilotDeps } from '@/modules/autopilot/application/autopilot';
import type { AgentStreamEvent } from '@/modules/agent/application/ports';

const plan = JSON.stringify({
  scenes: [
    { title: 'Scene One', durationInFrames: 300, items: [] },
    { title: 'Scene Two', durationInFrames: 300, items: [] },
    { title: 'Scene Three', durationInFrames: 300, items: [] },
  ],
  memoryNotes: 'notes',
});

const runtime = {
  name: 'test-runtime',
  run: async function* (): AsyncGenerator<AgentStreamEvent> {
    yield { type: 'status', message: plan };
  },
};

const buildDeps = (options: { failingScene?: string } = {}) => {
  const emitted: { type: string; message?: string }[] = [];
  const enqueue = vi.fn(async () => ({ jobId: `job-${enqueue.mock.calls.length + 1}` }));
  const createScene = vi.fn(async (_actor: unknown, cmd: { title: string }) => {
    if (cmd.title === options.failingScene) throw new Error('scene creation exploded');
    return { isErr: () => false, isOk: () => true, value: { id: `scene-${cmd.title}` } };
  });
  const deps = {
    projects: {
      findByIdForUser: vi.fn(async () => ({
        id: 'p1',
        userId: 'u1',
        prompt: 'make a teaser',
        projectAbsPath: '/tmp/p1',
      })),
    },
    scenes: { listByProjectForUser: vi.fn(async () => []) },
    tracks: {
      listBySceneForUser: vi.fn(async () => [
        {
          id: 'video-track',
          sceneId: 's',
          type: 'video',
          title: 'Video 1',
          position: 0,
          muted: false,
          volume: 100,
          solo: false,
          locked: false,
          transition: null,
          items: [],
        },
        {
          id: 'audio-track',
          sceneId: 's',
          type: 'audio',
          title: 'Audio 1',
          position: 1,
          muted: false,
          volume: 100,
          solo: false,
          locked: false,
          transition: null,
          items: [],
        },
      ]),
    },
    items: {
      listBySceneForUser: vi.fn(async () => []),
      assetsForItems: vi.fn(async () => new Map()),
      attachedAssets: vi.fn(async () => new Map()),
    },
    workspace: {
      readMemoryFile: vi.fn(async () => null),
      writeMemoryFile: vi.fn(async () => undefined),
    },
    queue: { enqueue },
    createScene,
    updateScene: vi.fn(async () => ({ isErr: () => false, isOk: () => true, value: undefined })),
    deleteTrackItem: vi.fn(async () => ({
      isErr: () => false,
      isOk: () => true,
      value: undefined,
    })),
    createTrackItem: vi.fn(async () => ({
      isErr: () => false,
      isOk: () => true,
      value: { itemId: 'item-1' },
    })),
    resolveRuntime: vi.fn(async () => runtime),
  };
  return { deps, emitted, enqueue, createScene };
};

describe('autopilot failsafe: the plan always finishes', () => {
  it('continues with the remaining scenes when one scene throws', async () => {
    const { deps, emitted, enqueue } = buildDeps({ failingScene: 'Scene Two' });
    const autopilot = runProjectAutopilot(deps as unknown as AutopilotDeps);

    const result = await autopilot.execute(
      { userId: 'u1' },
      'p1',
      (data) => {
        emitted.push({ type: data.type, message: data.message as string | undefined });
      },
      new AbortController().signal,
    );

    // The run finishes (ok) even though a scene failed.
    expect(result.isOk()).toBe(true);
    // Scenes One and Three were created; Scene Two failed but did not abort.
    const sceneEvents = emitted.filter((e) => e.type === 'autopilot-scene');
    expect(sceneEvents).toHaveLength(2);
    const failedEvents = emitted.filter((e) => e.type === 'autopilot-scene-failed');
    expect(failedEvents).toHaveLength(1);
    expect(failedEvents[0]?.message).toContain('Scene Two');
    // The run always ends with a done summary event.
    const done = emitted.find((e) => e.type === 'autopilot-done');
    expect(done?.message).toContain('Autopilot finished');
    // memory.md is still written so later runs build on what happened.
    expect(deps.workspace.writeMemoryFile).toHaveBeenCalledTimes(1);
    expect(enqueue).not.toHaveBeenCalled(); // plan has no items
  });
});

describe('autopilot resume', () => {
  it('continues an interrupted run without planning or creating twice', async () => {
    const { deps, createScene } = buildDeps();
    const saved = new Map<string, unknown>();
    const checkpoints = {
      load: async <T>(id: string) => (saved.get(id) as T | undefined) ?? null,
      save: async (id: string, data: unknown) => void saved.set(id, structuredClone(data)),
      clear: async (id: string) => void saved.delete(id),
    };
    const autopilot = runProjectAutopilot({ ...deps, checkpoints } as unknown as AutopilotDeps);
    const run = (signal: AbortSignal, onScene: () => void) =>
      autopilot.execute(
        { userId: 'u1' },
        'p1',
        (data) => {
          if (data.type === 'autopilot-scene') onScene();
        },
        signal,
        'job-autopilot',
      );

    const interrupted = new AbortController();
    await expect(run(interrupted.signal, () => interrupted.abort())).rejects.toThrow();
    await run(new AbortController().signal, () => {});

    expect(deps.resolveRuntime).toHaveBeenCalledTimes(1);
    const titles = createScene.mock.calls.map(([, cmd]) => cmd.title);
    expect(titles.filter((t) => t === 'Scene One')).toHaveLength(1);
    expect(saved.size).toBe(0);
  });
});
