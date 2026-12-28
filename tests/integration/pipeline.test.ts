import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { scene as sceneTable, trackItem as trackItemTable, user } from '@/server/db/schema';
import { createContainer, type StudioContainer } from '@/server/container';
import { runAgentGenerationJob } from '@/modules/agent/application/orchestrator';
import { createSceneContextLoader } from '@/modules/agent/infrastructure/scene-context-loader';
import { createTypeChecker } from '@/modules/agent/infrastructure/type-checker';
import { createLocalAgentRuntime } from '@/modules/agent/infrastructure/local-agent-runtime';
import { saveItemStateUnscoped } from '@/modules/timeline/infrastructure/track-item-repository';
import type { Actor } from '@/shared/types';
import { NotFoundError } from '@/shared/errors';
import { env } from '@/env';

let database: StudioDatabase;
let container: StudioContainer;
const actor: Actor = { userId: 'user-integration-1' };

beforeAll(async () => {
  database = createDatabase(env.DATABASE_PATH);
  container = createContainer(database.db);
  await database.db
    .insert(user)
    .values({
      id: actor.userId,
      name: 'Integration User',
      email: 'integration@example.com',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing();
});

afterAll(async () => {
  database.sqlite.close();
});

describe('studio pipeline: project → scene → item → generation', () => {
  let projectId = '';
  let sceneId = '';
  let videoTrackId = '';
  let audioTrackId = '';
  let itemId = '';

  it('creates a project with a scaffolded workspace and git repository', async () => {
    const result = await container.commands.createProject(actor, {
      name: 'Integration Project',
      description: 'Full pipeline test',
    });
    expect(result.isOk()).toBe(true);
    if (result.isOk()) projectId = result.value.id;
    expect(projectId).toBeTruthy();

    const project = await container.queries.getProject(actor, projectId);
    const projectDir = project.projectAbsPath;
    const stat = await fs.stat(projectDir);
    expect(stat.isDirectory()).toBe(true);
    // The workspace layout from the plan.
    for (const entry of ['package.json', 'pnpm-workspace.yaml', '.git', 'assets', 'scenes']) {
      await expect(fs.access(path.join(projectDir, entry))).resolves.toBeUndefined();
    }
  });

  it('creates a scene whose empty template renders', async () => {
    const result = await container.commands.createScene(actor, {
      projectId,
      title: 'Cold Open',
    });
    expect(result.isOk()).toBe(true);
    if (result.isOk()) sceneId = result.value.id;
    expect(sceneId).toBeTruthy();

    // Default tracks: Video 1 and Audio 1.
    const timeline = await container.queries.getSceneTimeline(actor, sceneId);
    expect(timeline.tracks).toHaveLength(2);
    expect(timeline.tracks[0]?.title).toBe('Video 1');
    expect(timeline.tracks[0]?.type).toBe('video');
    expect(timeline.tracks[1]?.title).toBe('Audio 1');
    videoTrackId = timeline.tracks[0]!.id;
    audioTrackId = timeline.tracks[1]!.id;

    // The scene template files were scaffolded and compiled.
    const scene = await container.queries.getScene(actor, sceneId);
    const files = await container.queries.listSceneFiles(actor, sceneId);
    expect(files).toContain('Root.tsx');
    expect(files).toContain('timeline.generated.tsx');
    expect(files).toContain('index.ts');
    const timelineCode = await container.queries.getSceneFileContent(
      actor,
      sceneId,
      'timeline.generated.tsx',
    );
    expect(timelineCode).toContain('AbsoluteFill');
    expect(scene.slug).toBe('cold-open');
  });

  it('adds a prompt item and compiles the timeline', async () => {
    const result = await container.commands.createTrackItem(actor, {
      trackId: videoTrackId,
      source: 'prompt',
      prompt: 'A neon title card',
      startFrame: 0,
      durationInFrames: 90,
    });
    expect(result.isOk()).toBe(true);
    itemId = result.isOk() ? result.value.itemId : '';
    expect(itemId).toBeTruthy();

    // Draft items without code render a placeholder.
    const code = await container.queries.getSceneFileContent(
      actor,
      sceneId,
      'timeline.generated.tsx',
    );
    expect(code).toContain('Draft item');
    expect(code).toContain('durationInFrames={90}');

    const itemPath = `items/${itemId}/index.tsx`;
    expect(await container.queries.getSceneFileContentState(actor, sceneId, itemPath)).toEqual({
      status: 'draft',
      content: null,
    });
    await database.db
      .update(trackItemTable)
      .set({ status: 'generating' })
      .where(eq(trackItemTable.id, itemId));
    try {
      expect(await container.queries.getSceneFileContentState(actor, sceneId, itemPath)).toEqual({
        status: 'generating',
        content: null,
      });
    } finally {
      await database.db
        .update(trackItemTable)
        .set({ status: 'draft' })
        .where(eq(trackItemTable.id, itemId));
    }
  });

  it('rejects overlapping items on the same track', async () => {
    const result = await container.commands.createTrackItem(actor, {
      trackId: videoTrackId,
      source: 'prompt',
      prompt: 'Overlapping',
      startFrame: 30,
      durationInFrames: 90,
    });
    expect(result.isErr()).toBe(true);
  });

  it('moves and resizes without a model call', async () => {
    const moved = await container.commands.moveTrackItem(actor, { itemId, startFrame: 15 });
    expect(moved.isOk()).toBe(true);
    const resized = await container.commands.resizeTrackItem(actor, {
      itemId,
      startFrame: 15,
      durationInFrames: 120,
    });
    expect(resized.isOk()).toBe(true);
    const timeline = await container.queries.getSceneTimeline(actor, sceneId);
    const item = timeline.tracks[0]?.items[0];
    expect(item?.startFrame).toBe(15);
    expect(item?.durationInFrames).toBe(120);
  });

  it('rejects audio assets on video tracks and vice versa', async () => {
    // A tiny valid PNG (magic bytes).
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]);
    const upload = await container.commands.uploadAsset(actor, { projectId, bytes: png });
    expect(upload.isOk()).toBe(true);
    const assetId = upload.isOk() ? upload.value.assetId : '';

    const onVideoTrack = await container.commands.createTrackItem(actor, {
      trackId: videoTrackId,
      source: 'asset',
      assetId,
      startFrame: 200,
      durationInFrames: 30,
    });
    expect(onVideoTrack.isOk()).toBe(true);

    const onAudioTrack = await container.commands.createTrackItem(actor, {
      trackId: audioTrackId,
      source: 'asset',
      assetId,
      startFrame: 0,
      durationInFrames: 30,
    });
    expect(onAudioTrack.isErr()).toBe(true);
  });

  it('queues a generation job and marks the item generating', async () => {
    const result = await container.commands.queueGenerateItem(actor, { itemId });
    expect(result.isOk()).toBe(true);
    const timeline = await container.queries.getSceneTimeline(actor, sceneId);
    expect(timeline.tracks[0]?.items[0]?.status).toBe('generating');
  });

  it('runs the generation pipeline: local runtime, typecheck, compile, commit', async () => {
    const contextLoader = createSceneContextLoader(database.db);
    const events: unknown[] = [];
    const result = await runAgentGenerationJob({
      contextLoader,
      workspace: container.workspace,
      typeChecker: createTypeChecker(),
      stillRenderer: {
        // Rendering a real still needs a browser; the pipeline behavior is
        // verified without it in this test.
        renderStill: async () => '/tmp/still.png',
      },
      timeline: container.timeline,
      saveItemState: (item) => saveItemStateUnscoped(database.db, item),
      createAgentRuntime: () => createLocalAgentRuntime(),
    })({
      jobId: 'job-test-1',
      itemId,
      projectId,
      signal: new AbortController().signal,
      isCancelled: async () => false,
      emit: async (data) => {
        events.push(data);
      },
    });

    expect(result).toBeUndefined();

    // The item is ready and its code was written and typechecks.
    const timeline = await container.queries.getSceneTimeline(actor, sceneId);
    const item = timeline.tracks[0]?.items.find((i) => i.id === itemId);
    expect(item?.status).toBe('ready');

    const entry = await container.queries.getSceneFileContent(
      actor,
      sceneId,
      `items/${itemId}/index.tsx`,
    );
    expect(entry).toContain('useCurrentFrame');
    expect(entry).toContain('A neon title card');

    const generated = await container.queries.getSceneFileContent(
      actor,
      sceneId,
      'timeline.generated.tsx',
    );
    expect(generated).toContain(`./items/${itemId}`);

    // The typechecker accepts the generated scene.
    const sceneRow = await database.db
      .select()
      .from(sceneTable)
      .where(eq(sceneTable.id, sceneId))
      .get();
    expect(sceneRow).toBeTruthy();
    const projectRow = await container.queries.getProject(actor, projectId);
    const typecheck = await createTypeChecker().checkScene(
      projectRow.projectAbsPath,
      sceneRow!.slug,
    );
    expect(typecheck.ok).toBe(true);

    // Progress events were recorded.
    expect(events.some((event) => (event as { type: string }).type === 'status')).toBe(true);
  });

  it('rejects an agent file with a forbidden import', async () => {
    const project = await container.queries.getProject(actor, projectId);
    const scene = await container.queries.getScene(actor, sceneId);
    await container.workspace.writeItemFile(
      project.projectAbsPath,
      scene.slug,
      itemId,
      'evil.ts',
      "import fs from 'node:fs';\nexport const x = 1;\n",
    );
    const typecheck = await createTypeChecker().checkScene(project.projectAbsPath, scene.slug);
    expect(typecheck.ok).toBe(false);
    expect(typecheck.errors.some((error) => error.message.includes('not allowed'))).toBe(true);
  });

  it('deletes a scene and its folder', async () => {
    const second = await container.commands.createScene(actor, { projectId, title: 'To Delete' });
    const secondId = second.isOk() ? second.value.id : '';
    const removed = await container.commands.deleteScene(actor, { sceneId: secondId });
    expect(removed.isOk()).toBe(true);
    await expect(container.queries.getScene(actor, secondId)).rejects.toThrow(NotFoundError);
  });

  it('selects effects on a prompt item and marks it stale', async () => {
    // The item was generated above, so it is ready.
    const timelineBefore = await container.queries.getSceneTimeline(actor, sceneId);
    const itemBefore = timelineBefore.tracks[0]?.items.find((i) => i.id === itemId);
    expect(itemBefore?.status).toBe('ready');

    const result = await container.commands.updateTrackItemEffects(actor, {
      itemId,
      effects: ['spring-entrance', 'not-an-effect', 'motion-blur'],
    });
    expect(result.isOk()).toBe(true);

    const timeline = await container.queries.getSceneTimeline(actor, sceneId);
    const item = timeline.tracks[0]?.items.find((i) => i.id === itemId);
    expect(item?.status).toBe('stale');
    expect(item?.effects).toEqual(['spring-entrance', 'motion-blur']);

    // The selected effects flow into the agent's brief.
    const context = await createSceneContextLoader(database.db).loadByItem(itemId);
    expect(context?.effects).toEqual(['spring-entrance', 'motion-blur']);
  });

  it('compiles a transition between consecutive items, plain Sequences otherwise', async () => {
    // The main scene's items (15–135, 200–230) are not consecutive: the
    // transition must not apply there.
    const setOnMain = await container.commands.updateTrack(actor, {
      trackId: videoTrackId,
      transition: 'transition-fade',
    });
    expect(setOnMain.isOk()).toBe(true);
    const mainCode = await container.queries.getSceneFileContent(
      actor,
      sceneId,
      'timeline.generated.tsx',
    );
    expect(mainCode).not.toContain('TransitionSeries');

    // A fresh scene with two adjacent items gets the real TransitionSeries.
    const scene = await container.commands.createScene(actor, {
      projectId,
      title: 'With Transition',
    });
    const transitionSceneId = scene.isOk() ? scene.value.id : '';
    const timeline = await container.queries.getSceneTimeline(actor, transitionSceneId);
    const trackId = timeline.tracks[0]!.id;
    const first = await container.commands.createTrackItem(actor, {
      trackId,
      source: 'prompt',
      prompt: 'Part one',
      startFrame: 0,
      durationInFrames: 90,
    });
    const second = await container.commands.createTrackItem(actor, {
      trackId,
      source: 'prompt',
      prompt: 'Part two',
      startFrame: 90,
      durationInFrames: 90,
    });
    expect(first.isOk() && second.isOk()).toBe(true);

    const applied = await container.commands.updateTrack(actor, {
      trackId,
      transition: 'transition-fade',
    });
    expect(applied.isOk()).toBe(true);

    const code = await container.queries.getSceneFileContent(
      actor,
      transitionSceneId,
      'timeline.generated.tsx',
    );
    expect(code).toContain(
      "import { TransitionSeries, linearTiming } from '@remotion/transitions'",
    );
    expect(code).toContain("from '@remotion/transitions/fade'");
    expect(code).toMatch(/<TransitionSeries\.Sequence durationInFrames=\{90\}/);
    expect(code).toContain('<TransitionSeries.Transition presentation={');
    expect(code).toContain('linearTiming({ durationInFrames: ');
    expect(code.match(/<TransitionSeries\.Sequence/g)).toHaveLength(2);

    // Clearing the transition falls back to plain Sequences.
    const cleared = await container.commands.updateTrack(actor, {
      trackId,
      transition: 'none',
    });
    expect(cleared.isOk()).toBe(true);
    const clearedCode = await container.queries.getSceneFileContent(
      actor,
      transitionSceneId,
      'timeline.generated.tsx',
    );
    expect(clearedCode).not.toContain('TransitionSeries');
  });

  it('applies the audio mixer: track gain, solo and the shared audio helper', async () => {
    const { sineWav } = await import('../helpers/wav');

    // Upload a real WAV; peaks are decoded at upload time.
    const upload = await container.commands.uploadAsset(actor, {
      projectId,
      bytes: sineWav(1),
    });
    expect(upload.isOk()).toBe(true);
    const assetId = upload.isOk() ? upload.value.assetId : '';
    const assetsList = await container.queries.listAssets(actor, projectId);
    const uploaded = assetsList.find((a) => a.id === assetId);

    // Place it on the audio track.
    const placed = await container.commands.createTrackItem(actor, {
      trackId: audioTrackId,
      source: 'asset',
      assetId,
      startFrame: 0,
      durationInFrames: 60,
    });
    expect(placed.isOk()).toBe(true);

    // Fader to 50%: the compiled clip volume must be halved.
    const gain = await container.commands.updateTrack(actor, {
      trackId: audioTrackId,
      volume: 50,
    });
    expect(gain.isOk()).toBe(true);
    let code = await container.queries.getSceneFileContent(
      actor,
      sceneId,
      'timeline.generated.tsx',
    );
    expect(code).toContain('volume={0.500}');

    // Solo the video track: the audio track is skipped entirely.
    const solo = await container.commands.updateTrack(actor, {
      trackId: videoTrackId,
      solo: true,
    });
    expect(solo.isOk()).toBe(true);
    code = await container.queries.getSceneFileContent(actor, sceneId, 'timeline.generated.tsx');
    expect(code).not.toContain('<Audio ');
    // The video track keeps playing but reports muted: false to prompt items.
    expect(code).toContain('<TrackAudioContext.Provider value={{ volume: 1.000, muted: false }}>');
    expect(code).toContain("import { TrackAudioContext } from './audio';");

    // The app-owned helper exists in the scene.
    const helper = await container.queries.getSceneFileContent(actor, sceneId, 'audio.ts');
    expect(helper).toContain('useTrackVolume');

    // Un-solo: the audio comes back with the fader gain applied.
    const unsolo = await container.commands.updateTrack(actor, {
      trackId: videoTrackId,
      solo: false,
    });
    expect(unsolo.isOk()).toBe(true);
    code = await container.queries.getSceneFileContent(actor, sceneId, 'timeline.generated.tsx');
    expect(code).toContain('<Audio ');
    expect(code).toContain('volume={0.500}');

    // Waveform peaks are stored on the asset.
    expect(uploaded).toBeDefined();
    expect(uploaded?.durationMs).toBe(1000);
  });

  it('locks tracks: every clip edit is blocked until unlocked', async () => {
    // Lock the audio track.
    const lock = await container.commands.updateTrack(actor, {
      trackId: audioTrackId,
      locked: true,
    });
    expect(lock.isOk()).toBe(true);

    // Creating an item on the locked track is refused.
    const created = await container.commands.createTrackItem(actor, {
      trackId: audioTrackId,
      source: 'prompt',
      prompt: 'should not land on a locked track',
      startFrame: 0,
      durationInFrames: 30,
    });
    expect(created.isErr()).toBe(true);

    // Moving and resizing existing items is refused.
    const sceneA = await container.queries.getSceneTimeline(actor, sceneId);
    const audioItems = sceneA.tracks.find((t) => t.id === audioTrackId)?.items ?? [];
    expect(audioItems.length).toBeGreaterThan(0);
    const itemId = audioItems[0]!.id;
    const moved = await container.commands.moveTrackItem(actor, { itemId, startFrame: 45 });
    expect(moved.isErr()).toBe(true);
    const resized = await container.commands.resizeTrackItem(actor, {
      itemId,
      startFrame: 0,
      durationInFrames: 120,
    });
    expect(resized.isErr()).toBe(true);
    const deleted = await container.commands.deleteTrackItem(actor, { itemId });
    expect(deleted.isErr()).toBe(true);

    // Unlock and the same move goes through.
    const unlock = await container.commands.updateTrack(actor, {
      trackId: audioTrackId,
      locked: false,
    });
    expect(unlock.isOk()).toBe(true);
    const movedAgain = await container.commands.moveTrackItem(actor, { itemId, startFrame: 45 });
    expect(movedAgain.isOk()).toBe(true);
  });

  it('does not mark a prompt item ready when the agent never creates its component', async () => {
    const projectResult = await container.commands.createProject(actor, {
      name: 'Missing Component Guard',
    });
    if (projectResult.isErr()) throw projectResult.error;
    const projectId = projectResult.value.id;

    const sceneResult = await container.commands.createScene(actor, {
      projectId,
      title: 'Missing Component',
    });
    if (sceneResult.isErr()) throw sceneResult.error;
    const sceneId = sceneResult.value.id;
    const timeline = await container.queries.getSceneTimeline(actor, sceneId);
    const videoTrack = timeline.tracks.find((track) => track.type === 'video');
    if (!videoTrack) throw new Error('Expected the new scene to have a video track.');

    const itemResult = await container.commands.createTrackItem(actor, {
      trackId: videoTrack.id,
      source: 'prompt',
      prompt: 'A generated clip with no component output',
      startFrame: 0,
      durationInFrames: 90,
    });
    if (itemResult.isErr()) throw itemResult.error;
    const itemId = itemResult.value.itemId;
    const queued = await container.commands.queueGenerateItem(actor, { itemId });
    if (queued.isErr()) throw queued.error;

    const events: Record<string, unknown>[] = [];
    const run = runAgentGenerationJob({
      contextLoader: createSceneContextLoader(database.db),
      workspace: container.workspace,
      typeChecker: createTypeChecker(),
      stillRenderer: { renderStill: async () => '/tmp/unused-still.png' },
      timeline: container.timeline,
      saveItemState: (item) => saveItemStateUnscoped(database.db, item),
      createAgentRuntime: () => ({
        name: 'empty-runtime',
        async *run() {
          yield { type: 'status' as const, message: 'Finished without writing a file.' };
        },
      }),
    });

    await expect(
      run({
        jobId: queued.value.jobId,
        itemId,
        projectId,
        signal: new AbortController().signal,
        isCancelled: async () => false,
        emit: async (data) => {
          events.push(data);
        },
      }),
    ).rejects.toThrow('Generation failed after');

    const result = await container.queries.getSceneTimeline(actor, sceneId);
    expect(result.tracks.find((track) => track.id === videoTrack.id)?.items[0]?.status).toBe(
      'failed',
    );
    expect(
      events.some(
        (event) => event.type === 'agent-error' && String(event.error).includes('was not created'),
      ),
    ).toBe(true);
  });
});
