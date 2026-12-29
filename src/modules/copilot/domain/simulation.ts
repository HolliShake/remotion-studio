/**
 * Simulated GitHub Copilot: when no real Copilot subscription is available
 * (offline, CI, evaluation), the studio can run its full Copilot experience
 * — model list, model selection, chat-driven generation — against a local
 * deterministic runtime. This module owns the pure domain data both the
 * copilot module (listing models, storing the simulated connection) and the
 * agent module (the runtime) share.
 */

/** Login shown in the UI while the simulated subscription is active. */
export const SIMULATED_COPILOT_LOGIN = 'copilot-simulator';

/** Sentinel token stored for a simulated connection. Never a real GitHub token. */
export const SIMULATED_COPILOT_TOKEN = 'simulated-copilot-subscription';

export interface SimulatedCopilotModel {
  /** Model id exactly as Copilot would accept it in `createSession({ model })`. */
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly vision: boolean;
  readonly reasoningEffort: boolean;
  readonly maxContextWindowTokens: number;
  /** Billing multiplier as Copilot reports it (1 = no premium multiplier). */
  readonly multiplier: number;
}

/**
 * A representative slice of the models a real Copilot subscription offers.
 * Ids, providers, context windows and billing multipliers mirror the real
 * catalog so model selection behaves like production.
 */
export const SIMULATED_COPILOT_MODELS: readonly SimulatedCopilotModel[] = [
  {
    id: 'gpt-4.1',
    name: 'GPT-4.1',
    provider: 'openai',
    vision: true,
    reasoningEffort: false,
    maxContextWindowTokens: 1_000_000,
    multiplier: 1,
  },
  {
    id: 'gpt-4.1-mini',
    name: 'GPT-4.1 Mini',
    provider: 'openai',
    vision: true,
    reasoningEffort: false,
    maxContextWindowTokens: 1_000_000,
    multiplier: 0.25,
  },
  {
    id: 'o4-mini',
    name: 'o4-mini',
    provider: 'openai',
    vision: true,
    reasoningEffort: true,
    maxContextWindowTokens: 200_000,
    multiplier: 0.33,
  },
  {
    id: 'claude-sonnet-4.5',
    name: 'Claude Sonnet 4.5',
    provider: 'anthropic',
    vision: true,
    reasoningEffort: false,
    maxContextWindowTokens: 1_000_000,
    multiplier: 1,
  },
  {
    id: 'gemini-2.5-pro',
    name: 'Gemini 2.5 Pro',
    provider: 'google',
    vision: true,
    reasoningEffort: true,
    maxContextWindowTokens: 1_000_000,
    multiplier: 1,
  },
  {
    id: 'gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    provider: 'google',
    vision: true,
    reasoningEffort: false,
    maxContextWindowTokens: 1_000_000,
    multiplier: 0.15,
  },
] as const;

/** Default when neither the user nor the environment picks a model. */
export const DEFAULT_SIMULATED_COPILOT_MODEL = 'gpt-4.1';

/** The simulated model catalog mapped onto the CopilotModelDTO shape. */
export const simulatedCopilotModelDTOs = (): {
  id: string;
  name: string;
  provider: string;
  vision: boolean;
  reasoningEffort: boolean;
  maxContextWindowTokens: number;
  policyState: string;
  multiplier: number;
}[] =>
  SIMULATED_COPILOT_MODELS.map((model) => ({
    id: model.id,
    name: model.name,
    provider: model.provider,
    vision: model.vision,
    reasoningEffort: model.reasoningEffort,
    maxContextWindowTokens: model.maxContextWindowTokens,
    policyState: 'enabled',
    multiplier: model.multiplier,
  })).sort((a, b) => a.name.localeCompare(b.name));

/** True when the stored connection is the simulated subscription. */
export const isSimulatedCopilotConnection = (login: string | null | undefined): boolean =>
  login === SIMULATED_COPILOT_LOGIN;

/** Resolves a configured model id to a catalog entry (or the default). */
export const resolveSimulatedCopilotModel = (
  modelId: string | null | undefined,
): SimulatedCopilotModel =>
  SIMULATED_COPILOT_MODELS.find((model) => model.id === modelId) ??
  (SIMULATED_COPILOT_MODELS.find(
    (model) => model.id === DEFAULT_SIMULATED_COPILOT_MODEL,
  ) as SimulatedCopilotModel);
