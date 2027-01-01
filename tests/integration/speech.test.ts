import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { user } from '@/server/db/schema';
import { createContainer, type StudioContainer } from '@/server/container';
import type { Actor } from '@/shared/types';
import { env } from '@/env';
import type { AudioGenerator, GeneratedAudio } from '@/modules/assets/application/ports';
import { framesForDuration } from '@/modules/assets/application/speech';
import { createWaveformComputer } from '@/modules/assets/infrastructure/asset-store';
import { runAudioGenerationJob } from '@/modules/agent/application/audio-job';
import { createSceneContextLoader } from '@/modules/agent/infrastructure/scene-context-loader';
import { sineWav } from '../helpers/wav';

let database: StudioDatabase;
/** The studio with a fake speech provider on the real stores. */
let studio: StudioContainer;
/** The studio as configured (its real provider is only asked for its status). */
let configured: StudioContainer;
const alice: Actor = { userId: 'user-speech-alice' };
const mallory: Actor = { userId: 'user-speech-mallory' };

/** A speech provider that "speaks" one second of 8 kHz sine per 10 characters. */
const fakeGenerator = (): AudioGenerator => ({
  name: 'fake-tts',
  configured: true,
  detail: 'fake provider for tests',
  info: { provider: 'qvac', model: 'fake' },
  async generate(request): Promise<GeneratedAudio> {
    const seconds = Math.max(1, Math.round(request.text.length / 10));
    return { bytes: sineWav(seconds), mimeType: 'audio/wav', durationMs: seconds * 1000 };
  },
});

beforeAll(async () => {
  database = createDatabase(env.DATABASE_PATH);
  const db = database.db;
  studio = createContainer(db, { audioGenerator: fakeGenerator() });
  configured = createContainer(db);
  for (const actor of [alice, mallory]) {
    await db
      .insert(user)
      .values({
        id: actor.userId,
        name: actor.userId,
        email: `${actor.userId}@example.com`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
  }
});

afterAll(async () => {
  database.sqlite.close();
});

describe('speech: text → asset → scene attachment', () => {
  let projectId = '';
  let sceneId = '';
  let audioTrackId = '';
  let videoTrackId: string = '';
  let fps = 30;
  let generatedAssetId = '';

  beforeAll(async () => {
    const project = await studio.commands.createProject(alice, { name: 'Narration' });
    if (project.isOk()) projectId = project.value.id;
    const scene = await studio.commands.createScene(alice, { projectId, title: 'Narration' });
    if (scene.isOk()) sceneId = scene.value.id;
    const timeline = await studio.queries.getSceneTimeline(alice, sceneId);
    fps = (await studio.queries.getScene(alice, sceneId)).fps;
    videoTrackId = timeline.tracks.find((t) => t.type === 'video')!.id;
    audioTrackId = timeline.tracks.find((t) => t.type === 'audio')!.id;
  });

  it('turns text into a generated audio asset with duration and waveform', async () => {
    const result = await studio.commands.synthesizeSpeech(alice, {
      projectId,
      text: 'Hello from the test narrator.', // 29 chars → 3 s
    });
    expect(result.isOk()).toBe(true);
    if (result.isErr()) return;
    generatedAssetId = result.value.assetId;
    expect(result.value).toMatchObject({ durationMs: 3000, mimeType: 'audio/wav' });

    const asset = (await studio.queries.listAssets(alice, projectId)).find(
      (a) => a.id === generatedAssetId,
    );
    expect(asset).toMatchObject({ kind: 'audio', origin: 'generated', durationMs: 3000 });
    expect(asset?.name).toBe(`${generatedAssetId}.wav`);
    const project = await studio.queries.getProject(alice, projectId);
    await expect(
      fs.access(path.join(project.projectAbsPath, 'assets', asset!.name)),
    ).resolves.toBeUndefined();

    // The audio can be read back through the content query.
    const content = await studio.queries.getAssetContent(alice, generatedAssetId);
    expect(content.mimeType).toBe('audio/wav');
    expect(content.bytes.byteLength).toBe(sineWav(3).byteLength);
  });

  it('rejects empty and oversized text', async () => {
    expect(
      (await studio.commands.synthesizeSpeech(alice, { projectId, text: '   ' })).isErr(),
    ).toBe(true);
    expect(
      (
        await studio.commands.synthesizeSpeech(alice, { projectId, text: 'x'.repeat(4_001) })
      ).isErr(),
    ).toBe(true);
  });

  it("surfaces a provider failure with the provider's own message", async () => {
    const broken = createContainer(database.db, {
      audioGenerator: {
        ...fakeGenerator(),
        async generate() {
          throw new Error('Local speech generation failed: model file not found');
        },
      },
    });
    const result = await broken.commands.synthesizeSpeech(alice, { projectId, text: 'Anything' });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.message).toMatch(/model file not found/);
  });

  it('reports the configured provider through speechStatus', () => {
    const status = studio.commands.speechStatus();
    expect(status).toMatchObject({ available: true, provider: 'qvac', name: 'fake-tts' });
    // The real provider is reported the same way.
    expect(configured.commands.speechStatus()).toMatchObject({ provider: 'qvac' });
  });

  it('attaches generated speech to the audio track with a clip matching its length', async () => {
    const result = await studio.commands.attachAudioToScene(alice, {
      sceneId,
      assetId: generatedAssetId,
    });
    expect(result.isOk()).toBe(true);
    if (result.isErr()) return;
    expect(result.value).toMatchObject({ trackId: audioTrackId, startFrame: 0 });
    expect(result.value.durationInFrames).toBe(3 * fps);

    const audioTrack = (await studio.queries.getSceneTimeline(alice, sceneId)).tracks.find(
      (t) => t.id === audioTrackId,
    );
    expect(audioTrack?.items).toHaveLength(1);
    expect(audioTrack?.items[0]).toMatchObject({
      source: 'asset',
      assetId: generatedAssetId,
      status: 'ready',
      durationInFrames: 3 * fps,
    });
    expect(audioTrack?.items[0]?.waveform?.length).toBeGreaterThan(0);

    // The compiled timeline plays the attached file.
    const code = await studio.queries.getSceneFileContent(alice, sceneId, 'timeline.generated.tsx');
    expect(code).toContain(`<Audio src={staticFile('assets/${generatedAssetId}.wav')`);
  });

  it('speaks directly into a scene: a new asset, placed after the last clip', async () => {
    const before = (await studio.queries.listAssets(alice, projectId)).length;
    const result = await studio.commands.speakInScene(alice, {
      sceneId,
      text: 'Second line.', // 12 chars → 1 s
    });
    expect(result.isOk()).toBe(true);
    if (result.isErr()) return;
    expect(result.value).toMatchObject({
      startFrame: 3 * fps,
      durationInFrames: fps,
      durationMs: 1000,
      trackId: audioTrackId,
    });
    expect(result.value.assetId).not.toBe(generatedAssetId);
    expect(await studio.queries.listAssets(alice, projectId)).toHaveLength(before + 1);

    const audioTrack = (await studio.queries.getSceneTimeline(alice, sceneId)).tracks.find(
      (t) => t.id === audioTrackId,
    );
    expect(audioTrack?.items.map((item) => item.startFrame)).toEqual([0, 3 * fps]);
  });

  it('refuses a startFrame that overlaps an existing clip', async () => {
    const result = await studio.commands.attachAudioToScene(alice, {
      sceneId,
      assetId: generatedAssetId,
      startFrame: 10,
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.message).toMatch(/overlap/);
  });

  it('refuses non-audio assets and tracks that are not audio tracks', async () => {
    const wrongTrack = await studio.commands.attachAudioToScene(alice, {
      sceneId,
      assetId: generatedAssetId,
      trackId: videoTrackId,
      startFrame: 10_000,
    });
    expect(wrongTrack.isErr()).toBe(true);
    if (wrongTrack.isErr()) expect(wrongTrack.error.message).toMatch(/no audio track/);
  });

  it('keeps other users out of foreign assets, scenes and projects', async () => {
    const attach = await studio.commands.attachAudioToScene(mallory, {
      sceneId,
      assetId: generatedAssetId,
    });
    expect(attach.isErr()).toBe(true);
    if (attach.isErr()) expect(attach.error.message).toMatch(/not found/);

    expect(
      (await studio.commands.speakInScene(mallory, { sceneId, text: 'Mallory narrates.' })).isErr(),
    ).toBe(true);
    expect(
      (
        await studio.commands.synthesizeSpeech(mallory, { projectId, text: 'Mallory speaks.' })
      ).isErr(),
    ).toBe(true);
    await expect(studio.queries.getAssetContent(mallory, generatedAssetId)).rejects.toThrow();
    // A foreign project is indistinguishable from a missing one.
    await expect(studio.queries.listAssets(mallory, projectId)).rejects.toThrow(/not found/);
  });

  it('fits the audio-job clip to the generated speech', async () => {
    const item = await studio.commands.createTrackItem(alice, {
      trackId: audioTrackId,
      source: 'prompt',
      prompt: 'Twenty characters!!', // 19 chars → 2 s
      startFrame: 10_000,
      durationInFrames: 90,
    });
    expect(item.isOk()).toBe(true);
    if (item.isErr()) return;
    const queued = await studio.commands.queueGenerateItem(alice, { itemId: item.value.itemId });
    expect(queued.isOk()).toBe(true);
    if (queued.isErr()) return;

    const db = studio.db;
    const { saveItemStateUnscoped, createTrackItemRepository } =
      await import('@/modules/timeline/infrastructure/track-item-repository');
    const { createAssetInspector, createAssetStore } =
      await import('@/modules/assets/infrastructure/asset-store');
    const { createAssetRepository } =
      await import('@/modules/assets/infrastructure/asset-repository');
    const events: Record<string, unknown>[] = [];
    await runAudioGenerationJob({
      contextLoader: createSceneContextLoader(db),
      audioGenerator: fakeGenerator(),
      waveform: createWaveformComputer(),
      inspector: createAssetInspector(),
      assets: createAssetRepository(db),
      store: createAssetStore(),
      items: createTrackItemRepository(db),
      timeline: studio.timeline,
      workspace: studio.workspace,
      saveItemState: (state) => saveItemStateUnscoped(db, state),
    })({
      jobId: queued.value.jobId,
      itemId: item.value.itemId,
      projectId,
      signal: new AbortController().signal,
      isCancelled: async () => false,
      emit: (data) => {
        events.push(data);
        return Promise.resolve();
      },
    });

    const clip = (await studio.queries.getSceneTimeline(alice, sceneId)).tracks
      .find((t) => t.id === audioTrackId)!
      .items.find((i) => i.id === item.value.itemId);
    expect(clip).toMatchObject({ status: 'ready', durationInFrames: 2 * fps });
    expect(clip?.assetId).toBeTruthy();
    expect(events.at(-1)).toMatchObject({ status: 'succeeded', durationInFrames: 2 * fps });
  });

  it('applies a voice preset to the request and refuses one the provider cannot speak', async () => {
    const seen: { voice?: string; speed?: number; language?: string; engine?: string }[] = [];
    const recorder = createContainer(database.db, {
      audioGenerator: {
        ...fakeGenerator(),
        info: { provider: 'qvac', model: 'fake' },
        async generate(request) {
          seen.push(request);
          return fakeGenerator().generate(request, new AbortController().signal);
        },
      },
    });
    const ok = await recorder.commands.synthesizeSpeech(alice, {
      projectId,
      text: 'Preset please.',
      voice: 'en-male',
    });
    expect(ok.isOk()).toBe(true);
    expect(seen.at(-1)).toMatchObject({
      voice: 'M1',
      speed: 1,
      language: 'en',
      engine: 'supertonic',
    });

    const filipino = await recorder.commands.speakInScene(alice, {
      sceneId,
      text: 'Magandang umaga.',
      voice: 'fil-female',
    });
    expect(filipino.isErr()).toBe(true);
    if (filipino.isErr()) {
      expect(filipino.error.status).toBe(422);
      expect(filipino.error.message).toMatch(/No local GGUF speech engine speaks Filipino/);
    }
    // Nothing was generated or attached for the refused request.
    expect(seen).toHaveLength(1);
  });

  it('lists the presets with their availability in speechStatus', () => {
    const presets = studio.commands.speechStatus().presets;
    expect(presets.map((p) => p.id)).toEqual(['en-female', 'en-male', 'fil-female', 'fil-male']);
    expect(presets.find((p) => p.id === 'en-female')).toMatchObject({
      available: true,
      gender: 'female',
      targets: { qvac: { voice: 'F1' } },
    });
    expect(presets.find((p) => p.id === 'fil-male')?.available).toBe(false);
  });

  it('converts durations to frames and falls back to a default', () => {
    expect(framesForDuration(1000, 30)).toBe(30);
    expect(framesForDuration(1500, 30)).toBe(45);
    expect(framesForDuration(null, 30)).toBe(90);
    expect(framesForDuration(0, 30)).toBe(90);
    expect(framesForDuration(20, 60)).toBe(3); // never below the minimum
  });
});
