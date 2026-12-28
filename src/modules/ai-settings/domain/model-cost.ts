/**
 * Auto model selection by cost: the studio can store a sentinel instead of a
 * concrete model id and resolve it at generation time to the model with the
 * lowest credit/token consumption available to the user.
 */

/** Stored in place of a concrete model id; resolved at generation time. */
export const AUTO_CHEAPEST_MODEL = 'auto:cheapest';

export const isAutoCheapestModel = (model: string | null | undefined): boolean =>
  typeof model === 'string' && model.trim().toLowerCase() === AUTO_CHEAPEST_MODEL;

/** A provider's cheapest well-known model, the last-resort fallback. */
export const DEFAULT_CHEAPEST_MODEL: Record<string, string> = {
  anthropic: 'claude-3-5-haiku-latest',
  openai: 'gpt-4o-mini',
  deepseek: 'deepseek-chat',
  gemini: 'gemini-2.0-flash',
};

/**
 * Blended USD price per 1M tokens (roughly (input + 3x output) / 4) used as a
 * relative cost score when a provider lists models without prices. The exact
 * numbers only need to preserve the ordering between model families.
 */
const KNOWN_COSTS: { pattern: RegExp; cost: number }[] = [
  // ── budget tiers ──
  // Word-bounded so 'mini' does not match inside 'gemini'.
  { pattern: /(?:^|[^a-z])(?:haiku|mini|nano|lite|small)(?:[^a-z]|$)/i, cost: 0.5 },
  { pattern: /deepseek-chat|deepseek-v3/i, cost: 0.4 },
  { pattern: /(?:^|[^a-z])flash(?:[^a-z]|$)/i, cost: 0.3 },
  { pattern: /grok.*mini|gpt-oss/i, cost: 0.3 },
  // ── mid tiers ──
  { pattern: /sonnet|gpt-4o(?!-mini)|gpt-4\.1(?!-)|gpt-5(?!-mini|-nano)|chatgpt-4o/i, cost: 10 },
  { pattern: /gemini-(1|2)\.[0-9]+-pro|deepseek-v[0-9]|o4-mini/i, cost: 12 },
  // ── premium tiers ──
  { pattern: /opus|ultra|premium/i, cost: 50 },
  { pattern: /o[13](?!-mini)|reasoning|reasoner|thinking/i, cost: 60 },
  { pattern: /grok-[0-9]/i, cost: 30 },
];

/** Unknown model families default to the mid tier. */
const DEFAULT_COST = 15;

/**
 * Estimates the relative token cost of a model from its id. When real pricing
 * is unavailable (every provider here lists only ids), family heuristics give
 * a stable, conservative ordering: haiku/mini/flash/nano families are a
 * magnitude cheaper than sonnet/standard, which are far cheaper than
 * opus/reasoning tiers.
 */
export const estimateModelCost = (modelId: string): number => {
  const id = modelId.toLowerCase();
  for (const entry of KNOWN_COSTS) {
    if (entry.pattern.test(id)) return entry.cost;
  }
  return DEFAULT_COST;
};

export interface CostedModel {
  id: string;
  /** Copilot billing multiplier of the subscription (1 = standard). */
  multiplier?: number | null;
}

/**
 * Picks the model with the lowest credit/token consumption:
 * - Copilot models carry a billing multiplier — the actual credit consumption
 *   per request — which wins when present.
 * - Everything else is ranked by the estimated token price of its family.
 */
export const pickCheapestModel = <T extends CostedModel>(models: T[]): T | undefined => {
  if (models.length === 0) return undefined;
  const normalizedCost = (model: T): number =>
    model.multiplier != null ? model.multiplier : estimateModelCost(model.id) / 10;
  return models.slice().sort((a, b) => {
    const byCost = normalizedCost(a) - normalizedCost(b);
    if (byCost !== 0) return byCost;
    return estimateModelCost(a.id) - estimateModelCost(b.id) || a.id.localeCompare(b.id);
  })[0];
};

/** Human label for a stored model value, sentinel aware. */
export const modelLabel = (model: string | null | undefined): string | null => {
  if (model == null || model.trim().length === 0) return null;
  return isAutoCheapestModel(model) ? 'auto (cheapest)' : model;
};
