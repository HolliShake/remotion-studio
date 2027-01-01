import type { AudioGenerator, WaveformComputer } from '@/modules/assets/application/ports';
import type { AssetRepository, AssetStore } from '@/modules/assets/application/ports';
import { framesForDuration, saveGeneratedAudio } from '@/modules/assets/application/speech';
import { TrackItem } from '@/modules/timeline/domain/track-item';
import type { AssetInspector } from '@/modules/assets/application/ports';
import type { TimelineService, TrackItemRepository } from '@/modules/timeline/application/ports';
import type { FileWorkspace } from '@/modules/projects/application/ports';
import type { SceneContextLoader } from './ports';
import type { GenerationJobContext } from './orchestrator';

export interface AudioJobDeps {
  contextLoader: SceneContextLoader;
  audioGenerator: AudioGenerator;
  /** Generated audio gets a waveform too, for the timeline display. */
  waveform: WaveformComputer;
  inspector: AssetInspector;
  assets: AssetRepository;
  store: AssetStore;
  items: TrackItemRepository;
  timeline: TimelineService;
  workspace: FileWorkspace;
  saveItemState: (item: TrackItem['snapshot']) => Promise<void>;
}

/**
 * Copilot writes code, not sound: this job calls the AudioGenerator port,
 * saves the result as a generated asset, attaches it to the item and compiles.
 * The clip is resized to the length of the recording when the track has room.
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
      throw new Error(`No speech provider is available. ${deps.audioGenerator.detail}`);
    }
    await ctx.emit({ type: 'status', status: 'running', runtime: deps.audioGenerator.name });

    const text = context.item.prompt ?? '';
    const audio = await deps.audioGenerator.generate(
      { text, sceneTitle: context.scene.title, itemPrompt: text },
      ctx.signal,
    );
    const saved = await saveGeneratedAudio(
      deps,
      { projectId: context.projectId, projectAbsPath: context.projectAbsPath },
      audio,
    );

    // Fit the clip to the speech, but never over a neighbouring clip: when the
    // recording is longer than the room on the track, the clip keeps its end.
    const siblings = (
      await deps.items.listBySceneForUser({ userId: context.userId }, context.scene.id)
    ).filter((sibling) => sibling.trackId === context.item.trackId);
    let item = TrackItem.from(context.item).attachAsset(saved.assetId);
    if (saved.durationMs != null && saved.durationMs > 0) {
      const natural = framesForDuration(saved.durationMs, context.scene.fps);
      const next = siblings
        .filter((sibling) => sibling.startFrame > item.snapshot.startFrame)
        .sort((a, b) => a.startFrame - b.startFrame)[0];
      const room = next ? next.startFrame - item.snapshot.startFrame : Number.POSITIVE_INFINITY;
      const durationInFrames =
        natural <= room ? natural : Math.min(item.snapshot.durationInFrames, room);
      if (durationInFrames !== item.snapshot.durationInFrames && durationInFrames >= 3) {
        item = item.resize(item.snapshot.startFrame, durationInFrames);
      }
    }

    await deps.saveItemState(item.markReady().snapshot);
    await deps.timeline.compile(context.scene.id);
    await deps.workspace.commitSnapshot(
      context.projectAbsPath,
      `audio: item ${ctx.itemId} generated`,
    );
    await ctx.emit({
      type: 'status',
      status: 'succeeded',
      assetId: saved.assetId,
      durationMs: saved.durationMs,
      durationInFrames: item.snapshot.durationInFrames,
    });
  };
