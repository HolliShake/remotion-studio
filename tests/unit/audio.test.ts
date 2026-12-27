import { describe, expect, it } from 'vitest';
import { BadRequestError } from '@/shared/errors';
import {
  effectiveTrackAudio,
  validateTrackVolume,
  type TrackState,
} from '@/modules/timeline/domain/track';
import { createWaveformComputer } from '@/modules/assets/infrastructure/asset-store';

const track = (overrides: Partial<TrackState>): TrackState => ({
  id: crypto.randomUUID(),
  sceneId: 'scene-1',
  type: 'video',
  title: 'Video 1',
  position: 0,
  muted: false,
  volume: 100,
  solo: false,
  locked: false,
  transition: null,
  ...overrides,
});

describe('effectiveTrackAudio (Kdenlive mixer semantics)', () => {
  it('passes fader gain through when nothing is muted or soloed', () => {
    const video = track({ volume: 80 });
    const audio = track({ type: 'audio', volume: 120 });
    const result = effectiveTrackAudio([video, audio]);
    expect(result.get(video.id)).toEqual({ gain: 0.8, muted: false });
    expect(result.get(audio.id)).toEqual({ gain: 1.2, muted: false });
  });

  it('mutes a muted track regardless of gain', () => {
    const video = track({ muted: true, volume: 100 });
    expect(effectiveTrackAudio([video]).get(video.id)).toEqual({ gain: 0, muted: true });
  });

  it('solo silences every other track, video tracks included', () => {
    const soloed = track({ solo: true });
    const otherVideo = track({});
    const otherAudio = track({ type: 'audio' });
    const result = effectiveTrackAudio([soloed, otherVideo, otherAudio]);
    expect(result.get(soloed.id)).toEqual({ gain: 1, muted: false });
    expect(result.get(otherVideo.id)).toEqual({ gain: 0, muted: true });
    expect(result.get(otherAudio.id)).toEqual({ gain: 0, muted: true });
  });

  it('solo wins over an individual mute on the soloed track', () => {
    const soloedButMuted = track({ solo: true, muted: true });
    expect(effectiveTrackAudio([soloedButMuted]).get(soloedButMuted.id)).toEqual({
      gain: 0,
      muted: true,
    });
  });
});

describe('validateTrackVolume', () => {
  it('accepts integers between 0 and 150', () => {
    expect(validateTrackVolume(0)).toBe(0);
    expect(validateTrackVolume(100)).toBe(100);
    expect(validateTrackVolume(150)).toBe(150);
  });

  it('rejects out-of-range and fractional values', () => {
    expect(() => validateTrackVolume(-1)).toThrow(BadRequestError);
    expect(() => validateTrackVolume(151)).toThrow(BadRequestError);
    expect(() => validateTrackVolume(99.5)).toThrow(BadRequestError);
  });
});

/** A minimal 16-bit mono PCM WAV at 8 kHz for `seconds`. */
import { sineWav } from '../helpers/wav';

describe('waveform peaks', () => {
  it('decodes a WAV into peaks scaled by amplitude', async () => {
    const peaks = await createWaveformComputer().compute(sineWav(1, 0.8));
    expect(peaks).not.toBeNull();
    expect(peaks!.length).toBeGreaterThanOrEqual(24); // ~25 peaks per second
    expect(peaks!.length).toBeLessThanOrEqual(27);
    expect(Math.max(...peaks!)).toBeGreaterThan(0.5); // loud sine
    expect(Math.max(...peaks!)).toBeLessThanOrEqual(1);
  });

  it('returns null for undecodable bytes', async () => {
    const peaks = await createWaveformComputer().compute(new Uint8Array(64).fill(0x7f));
    expect(peaks).toBeNull();
  });
});
