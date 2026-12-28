import { BadRequestError, ConflictError, NotFoundError, DomainError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import { err, ok } from 'neverthrow';
import type { CommandResult } from '@/shared/result';
import type { TrackState } from '../domain/track';
import { TrackItem, overlapsAnySibling } from '../domain/track-item';
import {
  autoTrackTitle,
  validateTrackTitle,
  validateTrackTransition,
  validateTrackVolume,
} from '../domain/track';
import { wouldCreateCycle } from '@/modules/scenes/domain/scene';
import { parseAssetMentions } from '@/modules/assets/domain/asset';
import type { AssetRepository } from '@/modules/assets/application/ports';
import type { FileWorkspace } from '@/modules/projects/application/ports';
import type { SceneRepository } from '@/modules/scenes/application/ports';
import type { TrackItemRepository, TrackRepository, TimelineService, TrackPatch } from './ports';
import type { JobQueue } from '@/server/jobs/queue';

// ── Tracks ───────────────────────────────────────────────────────────────────

export type CreateTrackCommand = { sceneId: string; type: 'audio' | 'video' };

export const createTrack =
  (deps: { tracks: TrackRepository }) =>
  async (actor: Actor, cmd: CreateTrackCommand): Promise<CommandResult<{ trackId: string }>> => {
    const existing = await deps.tracks.listBySceneForUser(actor, cmd.sceneId);
    if (existing.length === 0) return err(new NotFoundError('scene'));
    const ofSameType = existing.filter((t) => t.type === cmd.type);
    const track = await deps.tracks.create({
      id: crypto.randomUUID(),
      sceneId: cmd.sceneId,
      type: cmd.type,
      title: autoTrackTitle(cmd.type, ofSameType.length),
      position: Math.max(...existing.map((t) => t.position)) + 1,
    });
    return ok({ trackId: track.id });
  };

export type UpdateTrackCommand = { trackId: string } & TrackPatch;

/** Loads a track and rejects edits when it is locked (Kdenlive lock). */
const requireUnlockedTrack = async (
  tracks: TrackRepository,
  actor: Actor,
  trackId: string,
): Promise<TrackState | 'locked' | 'missing'> => {
  const track = await tracks.findByIdForUser(actor, trackId);
  if (!track) return 'missing';
  if (track.locked) return 'locked';
  return track;
};

export const updateTrack =
  (deps: { tracks: TrackRepository; timeline: TimelineService }) =>
  async (actor: Actor, cmd: UpdateTrackCommand): Promise<CommandResult<void>> => {
    const track = await deps.tracks.findByIdForUser(actor, cmd.trackId);
    if (!track) return err(new NotFoundError('track'));
    const patch: TrackPatch = {};
    if (cmd.title !== undefined) patch.title = validateTrackTitle(cmd.title);
    if (cmd.muted !== undefined) patch.muted = cmd.muted;
    if (cmd.position !== undefined && cmd.position >= 0) patch.position = cmd.position;
    if (cmd.volume !== undefined) patch.volume = validateTrackVolume(cmd.volume);
    if (cmd.solo !== undefined) patch.solo = cmd.solo;
    if (cmd.locked !== undefined) patch.locked = cmd.locked;
    if (cmd.transition !== undefined) {
      patch.transition = validateTrackTransition(track.type, cmd.transition);
    }
    await deps.tracks.update(actor, cmd.trackId, patch);
    // Audio (mute/solo/gain) and transition changes alter the compiled timeline.
    if (
      patch.muted !== undefined ||
      patch.volume !== undefined ||
      patch.solo !== undefined ||
      patch.transition !== undefined
    ) {
      await deps.timeline.compile(track.sceneId);
    }
    return ok();
  };

export type DeleteTrackCommand = { trackId: string };

export const deleteTrack =
  (deps: {
    tracks: TrackRepository;
    items: TrackItemRepository;
    workspace: FileWorkspace;
    timeline: TimelineService;
    queue: JobQueue;
    scenes: SceneRepository;
  }) =>
  async (actor: Actor, cmd: DeleteTrackCommand): Promise<CommandResult<void>> => {
    const track = await deps.tracks.findByIdForUser(actor, cmd.trackId);
    if (!track) return err(new NotFoundError('track'));
    const items = await deps.items.listBySceneForUser(actor, track.sceneId);
    const trackItems = items.filter((item) => item.trackId === track.id);
    const loadedItems = await Promise.all(
      trackItems.map((item) => deps.items.findByIdForUser(actor, item.id)),
    );
    const scene = await deps.scenes.findByIdForUser(actor, track.sceneId);
    if (!scene) return err(new NotFoundError('scene'));
    await deps.queue.cancelForResources(scene.projectId, {
      sceneIds: [scene.id],
      itemIds: trackItems.map((item) => item.id),
      cancelProjectScoped: true,
    });
    for (const [index, item] of trackItems.entries()) {
      const loaded = loadedItems[index];
      if (loaded)
        await deps.workspace.deleteItemFolder(loaded.projectAbsPath, loaded.sceneSlug, item.id);
      await deps.items.delete(actor, item.id);
    }
    await deps.tracks.delete(actor, cmd.trackId);
    await deps.timeline.compile(track.sceneId);
    return ok();
  };

// ── Track items ───────────────────────────────────────────────────────────────

export type CreateTrackItemCommand = {
  trackId: string;
  source: 'prompt' | 'asset' | 'scene';
  prompt?: string | null;
  assetId?: string | null;
  refSceneId?: string | null;
  startFrame: number;
  durationInFrames: number;
  trimStartFrame?: number;
  volume?: number;
  /** Built-in effect ids from the effects catalog (prompt items). */
  effects?: string[];
};

export const createTrackItem =
  (deps: {
    tracks: TrackRepository;
    items: TrackItemRepository;
    scenes: SceneRepository;
    assets: AssetRepository;
    timeline: TimelineService;
  }) =>
  async (actor: Actor, cmd: CreateTrackItemCommand): Promise<CommandResult<{ itemId: string }>> => {
    try {
      const track = await deps.tracks.findByIdForUser(actor, cmd.trackId);
      if (!track) return err(new NotFoundError('track'));
      if (track.locked) return err(new ConflictError('This track is locked. Unlock it first.'));

      // source decides which of prompt, assetId or refSceneId is required.
      const source = cmd.source;
      if (source === 'prompt' && (!cmd.prompt || cmd.prompt.trim().length === 0)) {
        return err(new BadRequestError('A prompt is required for prompt items.'));
      }
      if (source === 'asset' && !cmd.assetId) {
        return err(new BadRequestError('An asset is required for asset items.'));
      }
      if (source === 'scene' && !cmd.refSceneId) {
        return err(new BadRequestError('A scene is required for scene items.'));
      }

      let assetId: string | null = null;
      if (cmd.assetId) {
        const asset = await deps.assets.findByIdForUser(actor, cmd.assetId);
        if (!asset) return err(new NotFoundError('asset'));
        if (track.type === 'audio' && asset.kind !== 'audio') {
          return err(new BadRequestError('Only audio assets can be placed on an audio track.'));
        }
        assetId = asset.id;
      }

      if (cmd.refSceneId) {
        const refScene = await deps.scenes.findByIdForUser(actor, cmd.refSceneId);
        if (!refScene) return err(new NotFoundError('scene'));
        const parent = await deps.scenes.findByIdForUser(actor, track.sceneId);
        if (!parent) return err(new NotFoundError('scene'));
        if (refScene.projectId !== parent.projectId) {
          return err(new BadRequestError('A scene reference must stay in the same project.'));
        }
        const edges = await deps.scenes.referenceEdgesForUser(actor, parent.projectId);
        if (wouldCreateCycle(edges, parent.id, refScene.id)) {
          return err(new ConflictError('This scene reference would create a cycle.'));
        }
      }

      // Draft an entity first: it validates frame geometry and effect ids.
      const draft = TrackItem.from({
        id: crypto.randomUUID(),
        trackId: cmd.trackId,
        source,
        prompt: cmd.prompt?.trim() ? cmd.prompt : null,
        assetId,
        refSceneId: cmd.refSceneId ?? null,
        startFrame: cmd.startFrame,
        durationInFrames: cmd.durationInFrames,
        trimStartFrame: cmd.trimStartFrame ?? 0,
        volume: cmd.volume ?? 100,
        effects: source === 'prompt' ? (cmd.effects ?? []) : [],
        status: 'draft',
      });

      // Items on one track do not overlap.
      const siblings = (await deps.items.listBySceneForUser(actor, track.sceneId)).filter(
        (item) => item.trackId === cmd.trackId,
      );
      if (overlapsAnySibling(draft.snapshot, siblings)) {
        return err(new ConflictError('Items on one track cannot overlap.'));
      }

      const created = await deps.items.insert(draft.snapshot);
      if (created.source === 'prompt' && created.prompt) {
        const mentions = parseAssetMentions(created.prompt)
          .map((m) => m.id)
          .filter((id, index, all) => all.indexOf(id) === index);
        await deps.items.setPromptAndMentions(created.id, created.prompt, mentions);
      }
      await deps.timeline.compile(track.sceneId);
      return ok({ itemId: created.id });
    } catch (error) {
      return err(error as DomainError);
    }
  };

export type MoveTrackItemCommand = { itemId: string; startFrame: number };

export const moveTrackItem =
  (deps: { tracks: TrackRepository; items: TrackItemRepository; timeline: TimelineService }) =>
  async (actor: Actor, cmd: MoveTrackItemCommand): Promise<CommandResult<void>> => {
    const loaded = await deps.items.findByIdForUser(actor, cmd.itemId);
    if (!loaded) return err(new NotFoundError('track item'));
    const trackState = await requireUnlockedTrack(deps.tracks, actor, loaded.item.trackId);
    if (trackState === 'missing') return err(new NotFoundError('track'));
    if (trackState === 'locked')
      return err(new ConflictError('This track is locked. Unlock it first.'));
    const item = TrackItem.from(loaded.item);
    const moved = item.move(cmd.startFrame);
    const siblings = (await deps.items.listBySceneForUser(actor, loaded.sceneId)).filter(
      (sibling) => sibling.trackId === loaded.item.trackId,
    );
    if (overlapsAnySibling(moved.snapshot, siblings)) {
      return err(new ConflictError('Items on one track cannot overlap.'));
    }
    await deps.items.save(moved.snapshot);
    await deps.timeline.compile(loaded.sceneId);
    return ok();
  };

export type ResizeTrackItemCommand = {
  itemId: string;
  startFrame: number;
  durationInFrames: number;
};

/**
 * Dragging or resizing an item never needs a model call: the database owns
 * the timeline, and item components rescale via `useVideoConfig()`.
 */
export const resizeTrackItem =
  (deps: { tracks: TrackRepository; items: TrackItemRepository; timeline: TimelineService }) =>
  async (actor: Actor, cmd: ResizeTrackItemCommand): Promise<CommandResult<void>> => {
    try {
      const loaded = await deps.items.findByIdForUser(actor, cmd.itemId);
      if (!loaded) return err(new NotFoundError('track item'));
      const trackState = await requireUnlockedTrack(deps.tracks, actor, loaded.item.trackId);
      if (trackState === 'missing') return err(new NotFoundError('track'));
      if (trackState === 'locked')
        return err(new ConflictError('This track is locked. Unlock it first.'));
      const resized = TrackItem.from(loaded.item).resize(cmd.startFrame, cmd.durationInFrames);
      const siblings = (await deps.items.listBySceneForUser(actor, loaded.sceneId)).filter(
        (sibling) => sibling.trackId === loaded.item.trackId,
      );
      if (overlapsAnySibling(resized.snapshot, siblings)) {
        return err(new ConflictError('Items on one track cannot overlap.'));
      }
      await deps.items.save(resized.snapshot);
      await deps.timeline.compile(loaded.sceneId);
      return ok();
    } catch (error) {
      return err(error as DomainError);
    }
  };

export type UpdateTrackItemPromptCommand = { itemId: string; prompt: string };

export const updateTrackItemPrompt =
  (deps: {
    tracks: TrackRepository;
    items: TrackItemRepository;
    assets: AssetRepository;
    timeline: TimelineService;
  }) =>
  async (actor: Actor, cmd: UpdateTrackItemPromptCommand): Promise<CommandResult<void>> => {
    try {
      const loaded = await deps.items.findByIdForUser(actor, cmd.itemId);
      if (!loaded) return err(new NotFoundError('track item'));
      const promptTrack = await requireUnlockedTrack(deps.tracks, actor, loaded.item.trackId);
      if (promptTrack === 'missing') return err(new NotFoundError('track'));
      if (promptTrack === 'locked')
        return err(new ConflictError('This track is locked. Unlock it first.'));
      const updated = TrackItem.from(loaded.item).setPrompt(cmd.prompt);

      // Parse the mention IDs, reject any asset outside this project and
      // rewrite the join table in the same transaction.
      const mentioned = parseAssetMentions(cmd.prompt);
      const uniqueIds = [...new Set(mentioned.map((m) => m.id))];
      for (const assetId of uniqueIds) {
        const asset = await deps.assets.findByIdForUser(actor, assetId);
        if (!asset || asset.projectId !== loaded.projectId) {
          return err(new BadRequestError('The prompt mentions an asset from another project.'));
        }
      }
      await deps.items.setPromptAndMentions(updated.id, updated.snapshot.prompt ?? '', uniqueIds);
      await deps.items.save(updated.snapshot);
      await deps.timeline.compile(loaded.sceneId);
      return ok();
    } catch (error) {
      return err(error as DomainError);
    }
  };

export type UpdateTrackItemEffectsCommand = { itemId: string; effects: string[] };

/**
 * Selects the built-in effects for a prompt item. A change marks a ready
 * item stale because the generated code no longer matches the selection.
 */
export const updateTrackItemEffects =
  (deps: { tracks: TrackRepository; items: TrackItemRepository; timeline: TimelineService }) =>
  async (actor: Actor, cmd: UpdateTrackItemEffectsCommand): Promise<CommandResult<void>> => {
    try {
      const loaded = await deps.items.findByIdForUser(actor, cmd.itemId);
      if (!loaded) return err(new NotFoundError('track item'));
      const effectsTrack = await requireUnlockedTrack(deps.tracks, actor, loaded.item.trackId);
      if (effectsTrack === 'missing') return err(new NotFoundError('track'));
      if (effectsTrack === 'locked')
        return err(new ConflictError('This track is locked. Unlock it first.'));
      if (loaded.item.source !== 'prompt') {
        return err(new BadRequestError('Effects can only be set on prompt items.'));
      }
      const updated = TrackItem.from(loaded.item).setEffects(cmd.effects);
      await deps.items.save(updated.snapshot);
      await deps.timeline.compile(loaded.sceneId);
      return ok();
    } catch (error) {
      return err(error as DomainError);
    }
  };

export type UpdateTrackItemSettingsCommand = {
  itemId: string;
  volume?: number;
  trimStartFrame?: number;
};

export const updateTrackItemSettings =
  (deps: { tracks: TrackRepository; items: TrackItemRepository; timeline: TimelineService }) =>
  async (actor: Actor, cmd: UpdateTrackItemSettingsCommand): Promise<CommandResult<void>> => {
    try {
      const loaded = await deps.items.findByIdForUser(actor, cmd.itemId);
      if (!loaded) return err(new NotFoundError('track item'));
      const settingsTrack = await requireUnlockedTrack(deps.tracks, actor, loaded.item.trackId);
      if (settingsTrack === 'missing') return err(new NotFoundError('track'));
      if (settingsTrack === 'locked')
        return err(new ConflictError('This track is locked. Unlock it first.'));
      let item = TrackItem.from(loaded.item);
      if (cmd.volume !== undefined) item = item.setVolume(cmd.volume);
      if (cmd.trimStartFrame !== undefined) item = item.retrim(cmd.trimStartFrame);
      await deps.items.save(item.snapshot);
      await deps.timeline.compile(loaded.sceneId);
      return ok();
    } catch (error) {
      return err(error as DomainError);
    }
  };

export type DeleteTrackItemCommand = { itemId: string };

export const deleteTrackItem =
  (deps: {
    tracks: TrackRepository;
    items: TrackItemRepository;
    workspace: FileWorkspace;
    timeline: TimelineService;
    queue: JobQueue;
  }) =>
  async (actor: Actor, cmd: DeleteTrackItemCommand): Promise<CommandResult<void>> => {
    const loaded = await deps.items.findByIdForUser(actor, cmd.itemId);
    if (!loaded) return err(new NotFoundError('track item'));
    const delTrack = await requireUnlockedTrack(deps.tracks, actor, loaded.item.trackId);
    if (delTrack === 'missing') return err(new NotFoundError('track'));
    if (delTrack === 'locked')
      return err(new ConflictError('This track is locked. Unlock it first.'));
    await deps.queue.cancelForResources(loaded.projectId, {
      sceneIds: [loaded.sceneId],
      itemIds: [cmd.itemId],
      cancelProjectScoped: true,
    });
    await deps.items.delete(actor, cmd.itemId);
    await deps.workspace.deleteItemFolder(loaded.projectAbsPath, loaded.sceneSlug, cmd.itemId);
    await deps.timeline.compile(loaded.sceneId);
    return ok();
  };
