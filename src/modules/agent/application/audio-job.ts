import type { AudioGenerator, WaveformComputer } from '@/modules/assets/application/ports';
import type { AssetRepository, AssetStore } from '@/modules/assets/application/ports';
import { extensionForMime } from '@/modules/assets/domain/asset';
import { TrackItem } from '@/modules/timeline/domain/track-item';
import type { TimelineService } from '@/modules/timeline/application/ports';
import type { FileWorkspace } from '@/modules/projects/application/ports';
import type { SceneContextLoader } from './ports';
import type { GenerationJobContext } from './orchestrator';

export interface AudioJobDeps {
  contextLoader: SceneContextLoader;
  audioGenerator: AudioGenerator;
  /** Generated audio gets a waveform too, for the timeline display. */
  waveform: WaveformComputer;
  assets: AssetRepository;
  store: AssetStore;
  timeline: TimelineService;
  workspace: FileWorkspace;
  saveItemState: (item: TrackItem['snapshot']) => Promise<void>;
}

/**
 * Copilot writes code, not sound: this job calls the AudioGenerator port,
 * saves the result as a generated asset, attaches it to the item and compiles.
 */
export const runAudioGenerationJob =
  (deps: AudioJobDeps) =>
  async (ctx: GenerationJobContext): Promise<void> => {
    const context = await deps.contextLoader.loadByItem(ctx.itemId);
    // Worker jobs recheck ownership when the job runs, not only when queued.
    if (!context || context.projectId !== ctx.projectId) {
      throw new Error('The track item no longer exists in this project.');
    }
    if (!deps.audioGenerator.configured) {
      throw new Error(
        'No audio provider is configured. For OpenAI-compatible TTS set AUDIO_TTS_BASE_URL, AUDIO_TTS_MODEL and AUDIO_TTS_API_KEY; for local Chatterbox Turbo set AUDIO_TTS_PROVIDER=qvac-ggml and run `npm run tts:models:download`.',
      );
    }
    await ctx.emit({ type: 'status', status: 'running', runtime: deps.audioGenerator.name });

    const audio = await deps.audioGenerator.generate(
      {
        text: context.item.prompt ?? '',
        sceneTitle: context.scene.title,
        itemPrompt: context.item.prompt ?? '',
      },
      ctx.signal,
    );

    const assetId = crypto.randomUUID();
    const relativePath = await deps.store.save(
      context.projectAbsPath,
      assetId,
      audio.bytes,
      extensionForMime(audio.mimeType),
    );
    await deps.assets.create({
      id: assetId,
      projectId: context.projectId,
      kind: 'audio',
      origin: 'generated',
      relativePath,
      mimeType: audio.mimeType,
      durationMs: audio.durationMs,
      waveform: await deps.waveform.compute(audio.bytes),
    });

    const updated = TrackItem.from(context.item).attachAsset(assetId).markReady();
    await deps.saveItemState(updated.snapshot);
    await deps.timeline.compile(context.scene.id);
    await deps.workspace.commitSnapshot(
      context.projectAbsPath,
      `audio: item ${ctx.itemId} generated`,
    );
    await ctx.emit({ type: 'status', status: 'succeeded', assetId });
  };
