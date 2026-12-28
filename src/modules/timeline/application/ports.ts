import type { Result } from 'neverthrow';
import type { DomainError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import type { TrackItemState, ItemSource } from '../domain/track-item';
import type { TrackState, TrackType } from '../domain/track';
import type { AssetEntity } from '@/modules/assets/domain/asset';

export interface CreateTrackInput {
  id: string;
  sceneId: string;
  type: TrackType;
  title: string;
  position: number;
}

export interface TrackPatch {
  title?: string;
  muted?: boolean;
  position?: number;
  /** Mixer fader: track gain in percent (0-150). */
  volume?: number;
  /** Solo flag for the audio mixer. */
  solo?: boolean;
  /** Lock: blocks every edit to the track's clips. */
  locked?: boolean;
  /** Built-in transition id between consecutive items, or null to clear. */
  transition?: string | null;
}

export interface TrackRepository {
  create(input: CreateTrackInput): Promise<TrackState>;
  findByIdForUser(actor: Actor, trackId: string): Promise<TrackState | undefined>;
  listBySceneForUser(actor: Actor, sceneId: string): Promise<TrackState[]>;
  update(actor: Actor, trackId: string, patch: TrackPatch): Promise<void>;
  delete(actor: Actor, trackId: string): Promise<void>;
}

export interface TrackItemWithContext {
  item: TrackItemState;
  sceneId: string;
  sceneTitle: string;
  sceneSlug: string;
  projectId: string;
  projectAbsPath: string;
  trackType: TrackType;
  fps: number;
}

export interface CreateTrackItemInput {
  id: string;
  trackId: string;
  source: ItemSource;
  prompt: string | null;
  assetId: string | null;
  refSceneId: string | null;
  startFrame: number;
  durationInFrames: number;
  trimStartFrame: number;
  volume: number;
  effects: string[];
}

export interface TrackItemRepository {
  insert(input: CreateTrackItemInput): Promise<TrackItemState>;
  findByIdForUser(actor: Actor, itemId: string): Promise<TrackItemWithContext | undefined>;
  listBySceneForUser(actor: Actor, sceneId: string): Promise<TrackItemState[]>;
  save(item: TrackItemState): Promise<void>;
  delete(actor: Actor, itemId: string): Promise<void>;
  /** Asset ids mentioned in an item's prompt. */
  mentionedAssetIds(actor: Actor, itemId: string): Promise<string[]>;
  /** Assets attached to items (assetId column), keyed by asset id. */
  attachedAssets(
    actor: Actor,
    assetIds: (string | null | undefined)[],
  ): Promise<Map<string, AssetEntity>>;
  /** Rewrites the mention join rows; called in the same transaction as the prompt save. */
  setPromptAndMentions(itemId: string, prompt: string, assetIds: string[]): Promise<void>;
}

/**
 * Compiles the database timeline into `src/timeline.generated.tsx` for the
 * scene and schedules a preview rebuild. App-owned; the agent cannot edit it.
 */
export interface CompileOptions {
  /**
   * Set to false when compiling from inside a preview job's self-repair:
   * the caller is already rebuilding the bundle, so enqueueing another
   * preview job would loop forever.
   */
  enqueuePreview?: boolean;
}

export interface TimelineService {
  ensureDefaultTracks(sceneId: string): Promise<void>;
  compile(sceneId: string, options?: CompileOptions): Promise<Result<void, DomainError>>;
}
