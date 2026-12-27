import { describe, expect, it } from 'vitest';
import { BadRequestError } from '@/shared/errors';
import {
  EFFECT_CATALOG,
  ITEM_EFFECTS,
  TRANSITION_EFFECTS,
  TRANSITION_IMPORTS,
  describeEffectsForPrompt,
  isTransitionEffectId,
  validateItemEffectIds,
  validateTransitionId,
} from '@/modules/effects/domain/effects-catalog';
import {
  MAX_ITEM_EFFECTS,
  TrackItem,
  type TrackItemState,
} from '@/modules/timeline/domain/track-item';
import { validateTrackTransition } from '@/modules/timeline/domain/track';
import { decryptToken, encryptToken } from '@/modules/copilot/infrastructure/copilot-token-cipher';

const baseItem = (): TrackItemState => ({
  id: 'item-1',
  trackId: 'track-1',
  source: 'prompt',
  prompt: 'A neon title card',
  assetId: null,
  refSceneId: null,
  startFrame: 0,
  durationInFrames: 90,
  trimStartFrame: 0,
  volume: 100,
  effects: [],
  status: 'draft',
});

describe('effects catalog', () => {
  it('splits cleanly into item effects and transition effects', () => {
    expect(EFFECT_CATALOG.length).toBe(ITEM_EFFECTS.length + TRANSITION_EFFECTS.length);
    expect(ITEM_EFFECTS.length).toBeGreaterThan(10);
    expect(TRANSITION_EFFECTS.length).toBe(20);
  });

  it('drops unknown ids and dedupes', () => {
    expect(
      validateItemEffectIds(['spring-entrance', 'nope', 'spring-entrance', 'film-grain']),
    ).toEqual(['spring-entrance', 'film-grain']);
  });

  it('validates transition ids', () => {
    expect(validateTransitionId('transition-fade')).toBe('transition-fade');
    expect(validateTransitionId(null)).toBeNull();
    expect(validateTransitionId('spring-entrance')).toBeNull(); // item effect, not a transition
    expect(isTransitionEffectId('transition-swap')).toBe(true);
    expect(isTransitionEffectId('bogus')).toBe(false);
  });

  it('has an import mapping for every transition effect', () => {
    for (const effect of TRANSITION_EFFECTS) {
      const mapping = TRANSITION_IMPORTS[effect.id];
      expect(mapping, effect.id).toBeDefined();
      expect(mapping!.module).toMatch(/^@remotion\/transitions\//);
      expect(mapping!.name).toMatch(/^[a-z][A-Za-z]*$/);
    }
  });

  it('builds agent instructions from the selected effects', () => {
    const brief = describeEffectsForPrompt(['spring-entrance', 'motion-blur']);
    expect(brief).toContain('Spring entrance');
    expect(brief).toContain('spring({ frame, fps');
    expect(brief).toContain('@remotion/motion-blur');
    expect(describeEffectsForPrompt([])).toBe('');
  });
});

describe('TrackItem.setEffects', () => {
  it('marks a ready item stale when effects change', () => {
    const ready = TrackItem.from({ ...baseItem(), status: 'ready' });
    const updated = ready.setEffects(['spring-entrance']);
    expect(updated.snapshot.status).toBe('stale');
    expect(updated.snapshot.effects).toEqual(['spring-entrance']);
  });

  it('keeps a draft item draft', () => {
    const updated = TrackItem.from(baseItem()).setEffects(['spring-entrance']);
    expect(updated.snapshot.status).toBe('draft');
  });

  it('drops unknown ids and caps the selection', () => {
    const tooMany = ITEM_EFFECTS.slice(0, MAX_ITEM_EFFECTS + 2).map((effect) => effect.id);
    const updated = TrackItem.from(baseItem()).setEffects([...tooMany, 'not-an-effect']);
    expect(updated.snapshot.effects).toHaveLength(MAX_ITEM_EFFECTS);
    expect(updated.snapshot.effects).not.toContain('not-an-effect');
  });

  it('still validates other fields', () => {
    expect(() => TrackItem.from(baseItem()).setVolume(-1)).toThrow(BadRequestError);
  });
});

describe('track transitions', () => {
  it('accepts catalog transitions on video tracks', () => {
    expect(validateTrackTransition('video', 'transition-fade')).toBe('transition-fade');
    expect(validateTrackTransition('video', null)).toBeNull();
    expect(validateTrackTransition('video', 'unknown')).toBeNull();
  });

  it('always clears transitions on audio tracks', () => {
    expect(validateTrackTransition('audio', 'transition-fade')).toBeNull();
  });
});

describe('copilot token cipher', () => {
  it('round-trips a token', () => {
    const token = 'ghp_abcdefghijklmnopqrstuvwxyz123456';
    const encrypted = encryptToken(token);
    expect(encrypted).not.toContain(token);
    expect(decryptToken(encrypted)).toBe(token);
  });

  it('produces a different ciphertext for the same token', () => {
    const token = 'gho_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    expect(encryptToken(token)).not.toBe(encryptToken(token));
  });

  it('rejects tampered ciphertext', () => {
    const encrypted = encryptToken('ghp_abcdefghijklmnopqrstuvwxyz123456');
    const tampered = encrypted.slice(0, -4) + 'AAAA';
    expect(() => decryptToken(tampered)).toThrow();
  });
});
