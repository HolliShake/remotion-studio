import { BadRequestError } from '@/shared/errors';
import { isTransitionEffectId } from '@/modules/effects/domain/effects-catalog';
import type { TrackItemState } from './track-item';

export type TrackType = 'audio' | 'video';

export const TRACK_VOLUME_MIN = 0;
export const TRACK_VOLUME_MAX = 150;

export interface TrackState {
  id: string;
  sceneId: string;
  type: TrackType;
  title: string;
  position: number;
  muted: boolean;
  /** Track gain in percent (100 = unchanged); the mixer fader. */
  volume: number;
  /** When any track is soloed, only soloed tracks keep their audio. */
  solo: boolean;
  /** Lock: blocks every edit to the track's clips. */
  locked: boolean;
  /** Built-in transition id applied between consecutive items, or null. */
  transition: string | null;
}

export const TRACK_TITLE_MAX_LENGTH = 40;

/** The audio state the compiler applies for a track after mute/solo/gain. */
export interface EffectiveTrackAudio {
  /** 0 when the track is effectively muted, else gain 0..1.5. */
  gain: number;
  muted: boolean;
}

/**
 * Kdenlive solo semantics: if any track is soloed, every other track is
 * muted. A muted track always stays muted. Gain is the fader percentage.
 */
export const effectiveTrackAudio = (
  tracks: Pick<TrackState, 'id' | 'muted' | 'volume' | 'solo'>[],
): Map<string, EffectiveTrackAudio> => {
  const anySolo = tracks.some((track) => track.solo);
  return new Map(
    tracks.map((track) => [
      track.id,
      {
        muted: track.muted || (anySolo && !track.solo),
        gain: (track.muted || (anySolo && !track.solo) ? 0 : track.volume) / 100,
      },
    ]),
  );
};

export const validateTrackVolume = (volume: number): number => {
  if (!Number.isInteger(volume) || volume < TRACK_VOLUME_MIN || volume > TRACK_VOLUME_MAX) {
    throw new BadRequestError(
      `The track volume must be an integer between ${TRACK_VOLUME_MIN} and ${TRACK_VOLUME_MAX}.`,
    );
  }
  return volume;
};

export const validateTrackTitle = (title: string): string => {
  const trimmed = title.trim();
  if (trimmed.length === 0 || trimmed.length > TRACK_TITLE_MAX_LENGTH) {
    throw new Error(`The track title must be between 1 and ${TRACK_TITLE_MAX_LENGTH} characters.`);
  }
  return trimmed;
};

/** Only video tracks can carry a transition; audio tracks must pass null. */
export const validateTrackTransition = (
  type: TrackType,
  transition: string | null,
): string | null => {
  if (type !== 'video') return null;
  return isTransitionEffectId(transition) ? transition : null;
};

/** Auto titles: 'Video 1', 'Video 2', … renamable afterwards. */
export const autoTrackTitle = (type: TrackType, existingOfType: number): string => {
  const label = type === 'video' ? 'Video' : 'Audio';
  return `${label} ${existingOfType + 1}`;
};

/** Groups items of one track for overlap checks. */
export const groupByTrack = (items: TrackItemState[]): Map<string, TrackItemState[]> => {
  const byTrack = new Map<string, TrackItemState[]>();
  for (const item of items) {
    const bucket = byTrack.get(item.trackId);
    if (bucket) bucket.push(item);
    else byTrack.set(item.trackId, [item]);
  }
  return byTrack;
};
