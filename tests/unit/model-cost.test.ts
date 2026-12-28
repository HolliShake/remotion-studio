import { describe, expect, it } from 'vitest';
import {
  AUTO_CHEAPEST_MODEL,
  DEFAULT_CHEAPEST_MODEL,
  estimateModelCost,
  isAutoCheapestModel,
  modelLabel,
  pickCheapestModel,
} from '@/modules/ai-settings/domain/model-cost';

describe('model cost estimation', () => {
  it('ranks budget families below mid tiers below premium tiers', () => {
    const haiku = estimateModelCost('claude-3-5-haiku-latest');
    const sonnet = estimateModelCost('claude-3-7-sonnet-latest');
    const opus = estimateModelCost('claude-3-opus');
    expect(haiku).toBeLessThan(sonnet);
    expect(sonnet).toBeLessThan(opus);

    expect(estimateModelCost('gpt-4o-mini')).toBeLessThan(estimateModelCost('gpt-4o'));
    expect(estimateModelCost('deepseek-chat')).toBeLessThan(estimateModelCost('deepseek-reasoner'));
    expect(estimateModelCost('gemini-2.0-flash-001')).toBeLessThan(
      estimateModelCost('gemini-2.5-pro'),
    );
    expect(estimateModelCost('o4-mini')).toBeLessThan(estimateModelCost('o1'));
  });

  it('falls back to a mid-tier cost for unknown families', () => {
    expect(estimateModelCost('some-unknown-model')).toBeGreaterThan(0);
  });
});

describe('pickCheapestModel', () => {
  it('prefers the lowest Copilot billing multiplier', () => {
    const cheapest = pickCheapestModel([
      { id: 'gpt-4.1', multiplier: 1 },
      { id: 'claude-3.7-sonnet', multiplier: 2 },
      { id: 'gpt-4.1-mini', multiplier: 0.1 },
    ]);
    expect(cheapest?.id).toBe('gpt-4.1-mini');
  });

  it('ranks by token price when no multiplier is given', () => {
    const cheapest = pickCheapestModel([
      { id: 'claude-3-opus' },
      { id: 'claude-3-5-haiku-latest' },
      { id: 'claude-3-7-sonnet-latest' },
    ]);
    expect(cheapest?.id).toBe('claude-3-5-haiku-latest');
  });

  it('returns undefined for an empty list', () => {
    expect(pickCheapestModel([])).toBeUndefined();
  });

  it('breaks ties deterministically', () => {
    const cheapest = pickCheapestModel([{ id: 'b-model' }, { id: 'a-model' }]);
    expect(cheapest?.id).toBe('a-model');
  });
});

describe('sentinel handling', () => {
  it('recognizes the auto-cheapest sentinel case-insensitively', () => {
    expect(isAutoCheapestModel(AUTO_CHEAPEST_MODEL)).toBe(true);
    expect(isAutoCheapestModel(' Auto:Cheapest ')).toBe(true);
    expect(isAutoCheapestModel('gpt-4o')).toBe(false);
    expect(isAutoCheapestModel(null)).toBe(false);
  });

  it('labels the sentinel for display', () => {
    expect(modelLabel(AUTO_CHEAPEST_MODEL)).toBe('auto (cheapest)');
    expect(modelLabel('gpt-4o')).toBe('gpt-4o');
    expect(modelLabel(null)).toBeNull();
  });

  it('has a cheap default fallback for every provider', () => {
    for (const provider of ['anthropic', 'openai', 'deepseek', 'gemini']) {
      expect(DEFAULT_CHEAPEST_MODEL[provider]).toMatch(/./);
    }
  });
});
