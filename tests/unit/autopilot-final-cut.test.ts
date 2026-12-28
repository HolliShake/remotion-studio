import { describe, expect, it, vi } from 'vitest';
import { runProjectAutopilot, type AutopilotDeps } from '@/modules/autopilot/application/autopilot';
import type { AgentStreamEvent } from '@/modules/agent/application/ports';

/** Scene rows as the repository would return them (position order). */
type SceneRow = {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  slug: string;
  position: number;
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
  createdAt: Date;
  updatedAt: Date;
};

const makeScene = (title: string, durationInFrames: number, position: number): SceneRow => ({
  id: `scene-${title.toLowerCase().replace(/\s+/g, '-')}`,
  projectId: 'p1',
  title,
  description: null,
  slug: title.toLowerCase().replace(/\s+/g, '-'),
  position,
  fps: 30,
  width: 1920,
  height: 1080,
  durationInFrames,
  createdAt: new Date(),
  updatedAt: new Date(),
});

const buildDeps = (options: { plan: object }) => {
  const emitted: { type: string; message?: string; sceneId?: string }[] = [];
  const projectScenes: SceneRow[] = [];
  const createdItemCmds: { source: string; refSceneId?: string; startFrame: number }[] = [];
  const deletedItemIds: string[] = [];

  const runtime = {
    name: 'test-runtime',
    run: async function* (): AsyncGenerator<AgentStreamEvent> {
      yield { type: 'status', message: JSON.stringify(options.plan) };
    },
  };

  const deps = {
    projects: {
      findByIdForUser: vi.fn(async () => ({
        id: 'p1',
        userId: 'u1',
        prompt: 'make a teaser',
        projectAbsPath: '/tmp/p1',
      })),
    },
    scenes: {
      listByProjectForUser: vi.fn(async () =>
        [...projectScenes].sort((a, b) => a.position - b.position),
      ),
      findByIdForUser: vi.fn(async (_actor: unknown, sceneId: string) =>
        projectScenes.find((s) => s.id === sceneId),
      ),
    },
    tracks: {
      listBySceneForUser: vi.fn(async (actor: unknown, sceneId: string) => [
        {
          id: `video-track-${sceneId}`,
          sceneId,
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
          id: `audio-track-${sceneId}`,
          sceneId,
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
    queue: { enqueue: vi.fn(async () => ({ jobId: 'job-1' })) },
    createScene: vi.fn(
      async (_actor: unknown, cmd: { title: string; durationInFrames: number }) => {
        const scene = makeScene(cmd.title, cmd.durationInFrames, projectScenes.length);
        projectScenes.push(scene);
        return { isErr: () => false, isOk: () => true, value: scene };
      },
    ),
    updateScene: vi.fn(
      async (_actor: unknown, cmd: { sceneId: string; durationInFrames?: number }) => {
        const scene = projectScenes.find((s) => s.id === cmd.sceneId);
        if (scene && cmd.durationInFrames !== undefined) {
          scene.durationInFrames = cmd.durationInFrames;
        }
        return { isErr: () => false, isOk: () => true, value: undefined };
      },
    ),
    deleteTrackItem: vi.fn(async (_actor: unknown, cmd: { itemId: string }) => {
      deletedItemIds.push(cmd.itemId);
      return { isErr: () => false, isOk: () => true, value: undefined };
    }),
    createTrackItem: vi.fn(
      async (_actor: unknown, cmd: { source: string; refSceneId?: string; startFrame: number }) => {
        createdItemCmds.push({
          source: cmd.source,
          refSceneId: cmd.refSceneId,
          startFrame: cmd.startFrame,
        });
        return {
          isErr: () => false,
          isOk: () => true,
          value: { itemId: `item-${createdItemCmds.length}` },
        };
      },
    ),
    resolveRuntime: vi.fn(async () => runtime),
  };
  return { deps, emitted, projectScenes, createdItemCmds, deletedItemIds };
};

const run = async (
  harness: ReturnType<typeof buildDeps>,
): Promise<ReturnType<typeof runProjectAutopilot> extends never ? never : void> => {
  const autopilot = runProjectAutopilot(harness.deps as unknown as AutopilotDeps);
  await autopilot.execute(
    { userId: 'u1' },
    'p1',
    (data) => {
      harness.emitted.push({
        type: data.type,
        message: data.message as string | undefined,
        sceneId: data.sceneId as string | undefined,
      });
    },
    new AbortController().signal,
  );
};

const plan = {
  scenes: [
    { title: 'Hook', durationInFrames: 150, items: [] },
    { title: 'Demo', durationInFrames: 300, items: [] },
    { title: 'Outro', durationInFrames: 90, items: [] },
  ],
  memoryNotes: 'notes',
};

describe('autopilot final cut: one master scene holds every scene', () => {
  it('creates a Final Cut scene with scene-reference clips back to back in order', async () => {
    const harness = buildDeps({ plan });
    await run(harness);

    // One master scene, positioned after the content scenes.
    const master = harness.projectScenes.find((s) => s.title === 'Final Cut');
    expect(master).toBeDefined();
    expect(master?.durationInFrames).toBe(150 + 300 + 90);

    // Scene-reference items for every content scene, sequential start frames.
    const refItems = harness.createdItemCmds.filter((cmd) => cmd.source === 'scene');
    expect(refItems.map((cmd) => cmd.refSceneId)).toEqual([
      'scene-hook',
      'scene-demo',
      'scene-outro',
    ]);
    expect(refItems.map((cmd) => cmd.startFrame)).toEqual([0, 150, 450]);

    // The activity feed gets a final-cut milestone.
    const final = harness.emitted.find((e) => e.type === 'autopilot-final');
    expect(final?.message).toContain('Final cut assembled: 3 of 3 scene(s)');
    expect(final?.sceneId).toBe(master?.id);
    // The final-cut scene is excluded from the planner's existing-scenes list
    // (it is assembly, not content): its mock list is re-read as-is.
    const done = harness.emitted.find((e) => e.type === 'autopilot-done');
    expect(done?.message).toContain('Autopilot finished');
  });

  it('reuses the existing Final Cut on re-runs and rebuilds its clips', async () => {
    const harness = buildDeps({ plan });
    await run(harness);

    // Simulate the second run: the same project now has all scenes.
    const secondPlan = { scenes: [{ title: 'Bloopers', durationInFrames: 60, items: [] }] };
    const runtime2 = {
      name: 'test-runtime',
      run: async function* (): AsyncGenerator<AgentStreamEvent> {
        yield { type: 'status', message: JSON.stringify(secondPlan) };
      },
    };
    harness.deps.resolveRuntime = vi.fn(async () => runtime2);

    // The master track already holds 3 clips; the rebuild deletes them first.
    const masterClips = [0, 1, 2].map((index) => ({
      id: `old-clip-${index}`,
      trackId: 'video-track-scene-final-cut',
      source: 'scene',
      prompt: null,
      assetId: null,
      refSceneId: `scene-${index}`,
      startFrame: index * 150,
      durationInFrames: 150,
      trimStartFrame: 0,
      volume: 100,
      effects: [],
      status: 'ready',
      mentionedAssets: [],
      mentionedNames: [],
    }));
    (
      harness.deps.items as {
        listBySceneForUser: (
          actor: unknown,
          sceneId: string,
        ) => Promise<(typeof masterClips)[number][]>;
      }
    ).listBySceneForUser = vi.fn(async (_actor: unknown, sceneId: string) =>
      sceneId === 'scene-final-cut' ? masterClips : [],
    );

    await run(harness);

    // No second Final Cut scene was created.
    expect(harness.projectScenes.filter((s) => s.title === 'Final Cut')).toHaveLength(1);
    const master = harness.projectScenes.find((s) => s.title === 'Final Cut');
    // Duration updated to include the new scene.
    expect(master?.durationInFrames).toBe(150 + 300 + 90 + 60);
    // Old clips removed, then four references re-created in order.
    const removed = harness.deps.deleteTrackItem as unknown as {
      mock: { calls: unknown[][] };
    };
    expect(removed.mock.calls.length).toBeGreaterThanOrEqual(3);
    const refItems = harness.createdItemCmds.filter((cmd) => cmd.source === 'scene');
    expect(refItems.map((cmd) => cmd.refSceneId).slice(-4)).toEqual([
      'scene-hook',
      'scene-demo',
      'scene-outro',
      'scene-bloopers',
    ]);
    const final = harness.emitted.filter((e) => e.type === 'autopilot-final');
    expect(final.at(-1)?.message).toContain('4 of 4 scene(s)');
  });
});
