import { describe, expect, it } from 'vitest';
import { TrackItem, overlapsAnySibling, rangesOverlap } from '@/modules/timeline/domain/track-item';
import {
  wouldCreateCycle,
  slugifySceneTitle,
  validateSceneGeometry,
} from '@/modules/scenes/domain/scene';
import { parseAssetMentions } from '@/modules/assets/domain/asset';
import { autoTrackTitle } from '@/modules/timeline/domain/track';
import { BadRequestError } from '@/shared/errors';

describe('TrackItem entity', () => {
  const base = {
    id: 'item-1',
    trackId: 'track-1',
    source: 'prompt' as const,
    prompt: 'A bold title card',
    assetId: null,
    refSceneId: null,
    startFrame: 0,
    durationInFrames: 90,
    trimStartFrame: 0,
    volume: 100,
    effects: [],
    status: 'draft' as const,
  };

  it('resizes with valid geometry', () => {
    const resized = TrackItem.from(base).resize(30, 120);
    expect(resized.snapshot.startFrame).toBe(30);
    expect(resized.snapshot.durationInFrames).toBe(120);
  });

  it('rejects a negative start and a too-short duration', () => {
    expect(() => TrackItem.from(base).resize(-1, 90)).toThrow(BadRequestError);
    expect(() => TrackItem.from(base).resize(0, 2)).toThrow(BadRequestError);
  });

  it('marks a ready item stale when the prompt changes', () => {
    const ready = { ...base, status: 'ready' as const };
    expect(TrackItem.from(ready).setPrompt('New idea').snapshot.status).toBe('stale');
  });

  it('validates volume between 0 and 100', () => {
    expect(() => TrackItem.from(base).setVolume(101)).toThrow(BadRequestError);
    expect(TrackItem.from(base).setVolume(0).snapshot.volume).toBe(0);
  });
});

describe('overlap rules', () => {
  const item = { id: 'a', startFrame: 30, durationInFrames: 60 };
  const siblings = [
    { id: 'b', startFrame: 0, durationInFrames: 30 },
    { id: 'c', startFrame: 90, durationInFrames: 30 },
  ];

  it('allows touching neighbours but not overlapping ones', () => {
    expect(overlapsAnySibling(item, siblings)).toBe(false);
    expect(overlapsAnySibling({ ...item, startFrame: 29 }, siblings)).toBe(true);
    expect(overlapsAnySibling({ ...item, startFrame: 31 }, siblings)).toBe(true);
  });

  it('rangesOverlap handles adjacency', () => {
    const first = siblings[0]!;
    expect(rangesOverlap(item, first)).toBe(false);
    expect(rangesOverlap(item, { startFrame: 89, durationInFrames: 10 })).toBe(true);
  });
});

describe('scene domain', () => {
  it('slugifies titles to kebab-case folder names', () => {
    expect(slugifySceneTitle('Cold Open — Take 2!')).toBe('cold-open-take-2');
    expect(slugifySceneTitle('___')).toBe('scene');
  });

  it('rejects invalid geometry', () => {
    expect(() =>
      validateSceneGeometry({ fps: 10, width: 1920, height: 1080, durationInFrames: 100 }),
    ).toThrow();
    expect(() =>
      validateSceneGeometry({ fps: 30, width: 1920, height: 1080, durationInFrames: 100 }),
    ).not.toThrow();
  });

  it('detects reference cycles', () => {
    // A → B → C: adding C → A must be rejected.
    const edges = new Map([
      ['A', ['B']],
      ['B', ['C']],
    ]);
    expect(wouldCreateCycle(edges, 'C', 'A')).toBe(true);
    expect(wouldCreateCycle(edges, 'C', 'D')).toBe(false);
    expect(wouldCreateCycle(edges, 'A', 'A')).toBe(true);
  });
});

describe('asset mentions', () => {
  it('parses @[name](asset:id) mentions', () => {
    const prompt =
      'Use the @[logo.png](asset:11111111-1111-1111-1111-111111111111) and the @[theme.mp3](asset:22222222-2222-2222-2222-222222222222)';
    const mentions = parseAssetMentions(prompt);
    expect(mentions).toHaveLength(2);
    expect(mentions[1]?.name).toBe('theme.mp3');
  });

  it('ignores plain @ mentions without the asset format', () => {
    expect(parseAssetMentions('email me at test@example.com')).toHaveLength(0);
  });
});

describe('track titles', () => {
  it('auto-numbers Video and Audio tracks', () => {
    expect(autoTrackTitle('video', 0)).toBe('Video 1');
    expect(autoTrackTitle('audio', 2)).toBe('Audio 3');
  });
});
