import { BadRequestError, InvalidOperationError } from '@/shared/errors';
import { validateItemEffectIds } from '@/modules/effects/domain/effects-catalog';

export const MIN_ITEM_DURATION_FRAMES = 3;
export const MAX_ITEM_DURATION_FRAMES = 60 * 60 * 60; // one hour at 60 fps
export const MIN_ITEM_START_FRAME = 0;
export const MAX_ITEM_EFFECTS = 6;

export type ItemSource = 'prompt' | 'asset' | 'scene';
export type ItemStatus = 'draft' | 'generating' | 'ready' | 'stale' | 'failed';

export interface TrackItemState {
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
  /** Selected built-in effect ids from the effects catalog. */
  effects: string[];
  status: ItemStatus;
}

/** `source` decides which of prompt, assetId or refSceneId is required. */
export const requiredFieldForSource = (source: ItemSource): 'prompt' | 'assetId' | 'refSceneId' => {
  switch (source) {
    case 'prompt':
      return 'prompt';
    case 'asset':
      return 'assetId';
    case 'scene':
      return 'refSceneId';
  }
};

const validatePrompt = (prompt: string): string => {
  const trimmed = prompt.trim();
  if (trimmed.length === 0) throw new BadRequestError('The prompt must not be empty.');
  return trimmed.slice(0, 20_000);
};

export class TrackItem {
  constructor(private readonly state: TrackItemState) {}

  static from(state: TrackItemState): TrackItem {
    return new TrackItem({ ...state });
  }

  get snapshot(): TrackItemState {
    return { ...this.state };
  }

  get id(): string {
    return this.state.id;
  }

  get trackId(): string {
    return this.state.trackId;
  }

  get status(): ItemStatus {
    return this.state.status;
  }

  /**
   * Item components read their length from `useVideoConfig()`, so a resize
   * rescales the animation rather than cropping it.
   */
  resize(startFrame: number, durationInFrames: number): TrackItem {
    const start = this.validateStart(startFrame);
    const duration = this.validateDuration(durationInFrames);
    return new TrackItem({ ...this.state, startFrame: start, durationInFrames: duration });
  }

  move(startFrame: number): TrackItem {
    const start = this.validateStart(startFrame);
    return new TrackItem({ ...this.state, startFrame: start });
  }

  retrim(trimStartFrame: number): TrackItem {
    if (!Number.isInteger(trimStartFrame) || trimStartFrame < 0) {
      throw new BadRequestError('The trim start must be zero or a positive frame count.');
    }
    return new TrackItem({ ...this.state, trimStartFrame });
  }

  setVolume(volume: number): TrackItem {
    if (!Number.isInteger(volume) || volume < 0 || volume > 100) {
      throw new BadRequestError('The volume must be an integer between 0 and 100.');
    }
    return new TrackItem({ ...this.state, volume });
  }

  setPrompt(prompt: string): TrackItem {
    const validated = validatePrompt(prompt);
    const status: ItemStatus = this.state.status === 'ready' ? 'stale' : this.state.status;
    return new TrackItem({ ...this.state, prompt: validated, status });
  }

  /**
   * Selects built-in effects for this item. Unknown catalog ids are dropped,
   * the list is capped and a change marks a ready item stale (the generated
   * code no longer matches the selection).
   */
  setEffects(effectIds: string[]): TrackItem {
    const effects = validateItemEffectIds(effectIds).slice(0, MAX_ITEM_EFFECTS);
    const status: ItemStatus = this.state.status === 'ready' ? 'stale' : this.state.status;
    return new TrackItem({ ...this.state, effects, status });
  }

  markGenerating(): TrackItem {
    if (this.state.status === 'generating') {
      throw new InvalidOperationError('This item is already generating.');
    }
    return new TrackItem({ ...this.state, status: 'generating' });
  }

  markReady(): TrackItem {
    return new TrackItem({ ...this.state, status: 'ready' });
  }

  markFailed(): TrackItem {
    return new TrackItem({ ...this.state, status: 'failed' });
  }

  attachAsset(assetId: string): TrackItem {
    if (assetId.length === 0) throw new BadRequestError('The asset id must not be empty.');
    return new TrackItem({ ...this.state, assetId });
  }

  private validateStart(startFrame: number): number {
    if (!Number.isInteger(startFrame) || startFrame < MIN_ITEM_START_FRAME) {
      throw new BadRequestError('The start frame must be zero or a positive integer.');
    }
    return startFrame;
  }

  private validateDuration(durationInFrames: number): number {
    if (
      !Number.isInteger(durationInFrames) ||
      durationInFrames < MIN_ITEM_DURATION_FRAMES ||
      durationInFrames > MAX_ITEM_DURATION_FRAMES
    ) {
      throw new BadRequestError(
        `The duration must be between ${MIN_ITEM_DURATION_FRAMES} and ${MAX_ITEM_DURATION_FRAMES} frames.`,
      );
    }
    return durationInFrames;
  }
}

export interface FrameRange {
  startFrame: number;
  durationInFrames: number;
}

/** Items on one track do not overlap. */
export const rangesOverlap = (a: FrameRange, b: FrameRange): boolean =>
  a.startFrame < b.startFrame + b.durationInFrames &&
  b.startFrame < a.startFrame + a.durationInFrames;

export const overlapsAnySibling = (
  item: FrameRange & { id: string },
  siblings: (FrameRange & { id: string })[],
): boolean => siblings.some((sibling) => sibling.id !== item.id && rangesOverlap(item, sibling));

export const endFrame = (item: FrameRange): number => item.startFrame + item.durationInFrames;
