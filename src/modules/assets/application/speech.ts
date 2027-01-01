import {
  BadRequestError,
  ConflictError,
  DomainError,
  InvalidOperationError,
  NotFoundError,
} from '@/shared/errors';
import type { Actor } from '@/shared/types';
import { env } from '@/env';
import { err, ok } from 'neverthrow';
import type { CommandResult } from '@/shared/result';
import { extensionForMime } from '../domain/asset';
import { listVoicePresets, resolveVoice } from '../domain/voice-presets';
import type {
  AssetInspector,
  AssetRepository,
  AssetStore,
  AudioGenerator,
  GeneratedAudio,
  WaveformComputer,
} from './ports';
import type { ProjectRepository } from '@/modules/projects/application/ports';
import type { SceneRepository } from '@/modules/scenes/application/ports';
import {
  MIN_ITEM_DURATION_FRAMES,
  TrackItem,
  overlapsAnySibling,
} from '@/modules/timeline/domain/track-item';
import type {
  TimelineService,
  TrackItemRepository,
  TrackRepository,
} from '@/modules/timeline/application/ports';

export const MAX_SPEECH_CHARS = 4_000;
/** Item length used when an audio file's duration is unknown. */
export const DEFAULT_SPEECH_FRAMES = 90;

export const framesForDuration = (durationMs: number | null, fps: number): number =>
  durationMs == null || durationMs <= 0
    ? DEFAULT_SPEECH_FRAMES
    : Math.max(MIN_ITEM_DURATION_FRAMES, Math.round((durationMs / 1000) * fps));

export type SpeechVoiceControls = {
  voice?: string | undefined;
  speed?: number | undefined;
  language?: string | undefined;
};

export type SpeechDeps = {
  generator: AudioGenerator;
  waveform: WaveformComputer;
  inspector: AssetInspector;
  assets: AssetRepository;
  store: AssetStore;
};

/** Runs the speech provider and stores the result as a generated audio asset. */
export const synthesizeSpeech =
  (deps: SpeechDeps & { projects: ProjectRepository }) =>
  async (
    actor: Actor,
    cmd: { projectId: string; text: string } & SpeechVoiceControls,
    signal?: AbortSignal,
  ): Promise<CommandResult<{ assetId: string; durationMs: number | null; mimeType: string }>> => {
    try {
      const project = await deps.projects.findByIdForUser(actor, cmd.projectId);
      if (!project) return err(new NotFoundError('project'));
      return ok(
        await synthesizeSpeechInProject(deps, project.id, project.projectAbsPath, cmd, signal),
      );
    } catch (error) {
      return err(error as DomainError);
    }
  };

/**
 * Provider call + asset write, for callers that already verified the project
 * (the speech command and the worker's audio job share it).
 */
export const synthesizeSpeechInProject = async (
  deps: SpeechDeps,
  projectId: string,
  projectAbsPath: string,
  cmd: { text: string } & SpeechVoiceControls,
  signal?: AbortSignal,
): Promise<{ assetId: string; durationMs: number | null; mimeType: string }> => {
  const text = cmd.text.trim();
  if (!text) throw new BadRequestError('The text to speak must not be empty.');
  if (text.length > MAX_SPEECH_CHARS) {
    throw new BadRequestError(`The text must not exceed ${MAX_SPEECH_CHARS} characters.`);
  }
  if (!deps.generator.configured)
    throw new Error(`Speech generation is not available. ${deps.generator.detail}`);

  let audio: GeneratedAudio;
  try {
    audio = await deps.generator.generate(
      { text, sceneTitle: '', itemPrompt: text, ...voiceControls(cmd, deps.generator) },
      signal ?? new AbortController().signal,
    );
  } catch (error) {
    // Provider failures are plain errors; keep their message visible to the
    // UI and MCP instead of the generic "something went wrong".
    if (error instanceof DomainError || signal?.aborted) throw error;
    throw new InvalidOperationError(error instanceof Error ? error.message : String(error));
  }
  return saveGeneratedAudio(deps, { projectId, projectAbsPath }, audio);
};

/**
 * Turns the voice argument into provider settings: a preset id (from
 * `BUILTIN_VOICE_PRESETS` or `TTS_VOICE_PRESETS`) becomes that preset's voice,
 * speed and language; anything else is used as a raw voice id.
 */
const voiceControls = (
  cmd: SpeechVoiceControls,
  generator: AudioGenerator,
): SpeechVoiceControls => {
  const preset =
    cmd.voice === undefined
      ? undefined
      : resolveVoice(cmd.voice, generator.info.provider, env.TTS_VOICE_PRESETS);
  return {
    ...preset,
    ...(cmd.speed !== undefined ? { speed: cmd.speed } : {}),
    ...(cmd.language !== undefined ? { language: cmd.language } : {}),
  };
};

export const saveGeneratedAudio = async (
  deps: Pick<SpeechDeps, 'waveform' | 'inspector' | 'assets' | 'store'>,
  scope: { projectId: string; projectAbsPath: string },
  audio: GeneratedAudio,
): Promise<{ assetId: string; durationMs: number | null; mimeType: string }> => {
  // Providers that do not report a length (mp3 endpoints) get probed here,
  // the same way uploads are.
  const durationMs =
    audio.durationMs ??
    (await deps.inspector.inspect(audio.bytes).catch(() => null))?.durationMs ??
    null;
  const assetId = crypto.randomUUID();
  const relativePath = await deps.store.save(
    scope.projectAbsPath,
    assetId,
    audio.bytes,
    extensionForMime(audio.mimeType),
  );
  await deps.assets.create({
    id: assetId,
    projectId: scope.projectId,
    kind: 'audio',
    origin: 'generated',
    relativePath,
    mimeType: audio.mimeType,
    durationMs,
    waveform: await deps.waveform.compute(audio.bytes).catch(() => null),
  });
  return { assetId, durationMs, mimeType: audio.mimeType };
};

export type AttachAudioCommand = {
  sceneId: string;
  assetId: string;
  /** Defaults to the scene's first audio track. */
  trackId?: string | undefined;
  /** Defaults to after the last clip on the track. */
  startFrame?: number | undefined;
  volume?: number | undefined;
};

export type AttachAudioResult = {
  itemId: string;
  sceneId: string;
  trackId: string;
  startFrame: number;
  durationInFrames: number;
};

export type AttachAudioDeps = {
  scenes: SceneRepository;
  tracks: TrackRepository;
  items: TrackItemRepository;
  assets: AssetRepository;
  timeline: TimelineService;
};

/**
 * Places an audio asset on a scene's audio track as a clip whose length
 * matches the recording. TTS output reaches the timeline through this.
 */
export const attachAudioToScene =
  (deps: AttachAudioDeps) =>
  async (actor: Actor, cmd: AttachAudioCommand): Promise<CommandResult<AttachAudioResult>> => {
    try {
      const scene = await deps.scenes.findByIdForUser(actor, cmd.sceneId);
      if (!scene) return err(new NotFoundError('scene'));
      const asset = await deps.assets.findByIdForUser(actor, cmd.assetId);
      if (!asset) return err(new NotFoundError('asset'));
      if (asset.kind !== 'audio')
        return err(new BadRequestError('Only audio assets can be attached as speech or sound.'));
      if (asset.projectId !== scene.projectId) {
        return err(new BadRequestError('The asset belongs to another project.'));
      }

      const tracks = await deps.tracks.listBySceneForUser(actor, scene.id);
      const audioTracks = tracks
        .filter((t) => t.type === 'audio')
        .sort((a, b) => a.position - b.position);
      const track = cmd.trackId ? audioTracks.find((t) => t.id === cmd.trackId) : audioTracks[0];
      if (!track)
        return err(new BadRequestError('The scene has no audio track to attach audio to.'));
      if (track.locked)
        return err(new ConflictError('This audio track is locked. Unlock it first.'));

      const siblings = (await deps.items.listBySceneForUser(actor, scene.id)).filter(
        (item) => item.trackId === track.id,
      );
      const startFrame =
        cmd.startFrame ??
        siblings.reduce((end, item) => Math.max(end, item.startFrame + item.durationInFrames), 0);
      const item = TrackItem.from({
        id: crypto.randomUUID(),
        trackId: track.id,
        source: 'asset',
        prompt: null,
        assetId: asset.id,
        refSceneId: null,
        startFrame,
        durationInFrames: framesForDuration(asset.durationMs, scene.fps),
        trimStartFrame: 0,
        volume: cmd.volume ?? 100,
        effects: [],
        status: 'draft',
      }).markReady();
      if (overlapsAnySibling(item.snapshot, siblings)) {
        return err(
          new ConflictError(
            `The clip (${item.snapshot.durationInFrames} frames at ${startFrame}) would overlap another clip on ${track.title}. Choose another startFrame.`,
          ),
        );
      }

      // Rows are inserted as drafts by the repository; the clip is complete, so
      // it is marked ready right away.
      const { status: _status, ...input } = item.snapshot;
      await deps.items.insert(input);
      await deps.items.save(item.snapshot);
      await deps.timeline.compile(scene.id);
      return ok({
        itemId: item.id,
        sceneId: scene.id,
        trackId: track.id,
        startFrame,
        durationInFrames: item.snapshot.durationInFrames,
      });
    } catch (error) {
      return err(error as DomainError);
    }
  };

export type SpeakInSceneCommand = AttachAudioCommand & { text: string } & SpeechVoiceControls;

/** Synthesizes speech and attaches it to the scene's audio track in one step. */
export const speakInScene =
  (deps: SpeechDeps & AttachAudioDeps & { projects: ProjectRepository }) =>
  async (
    actor: Actor,
    cmd: {
      sceneId: string;
      text: string;
      trackId?: string;
      startFrame?: number;
    } & SpeechVoiceControls,
    signal?: AbortSignal,
  ): Promise<CommandResult<AttachAudioResult & { assetId: string; durationMs: number | null }>> => {
    try {
      const scene = await deps.scenes.findByIdForUser(actor, cmd.sceneId);
      if (!scene) return err(new NotFoundError('scene'));
      const project = await deps.projects.findByIdForUser(actor, scene.projectId);
      if (!project) return err(new NotFoundError('project'));

      const speech = await synthesizeSpeechInProject(
        deps,
        project.id,
        project.projectAbsPath,
        cmd,
        signal,
      );
      const attached = await attachAudioToScene(deps)(actor, {
        sceneId: scene.id,
        assetId: speech.assetId,
        trackId: cmd.trackId,
        startFrame: cmd.startFrame,
      });
      if (attached.isErr()) return err(attached.error);
      return ok({ ...attached.value, assetId: speech.assetId, durationMs: speech.durationMs });
    } catch (error) {
      return err(error as DomainError);
    }
  };

/** Whether the speech provider is ready, for the UI and the MCP `tts_status` tool. */
export const speechStatus = (generator: AudioGenerator) => ({
  available: generator.configured,
  name: generator.name,
  ...generator.info,
  detail: generator.detail,
  /** Voice presets with their availability on the active provider. */
  presets: listVoicePresets(generator.info.provider, env.TTS_VOICE_PRESETS),
});
