/** Client-facing shape of one model in the Copilot subscription. */
export interface CopilotModelDTO {
  /** Model identifier, e.g. "claude-sonnet-4.5". */
  id: string;
  name: string;
  /** Serving provider id when attributed (e.g. "anthropic"). */
  provider: string | null;
  /** Supports image input. */
  vision: boolean;
  /** Supports reasoning effort configuration. */
  reasoningEffort: boolean;
  /** Context window limit in tokens. */
  maxContextWindowTokens: number | null;
  /** Subscription policy state: enabled / disabled / unconfigured. */
  policyState: string | null;
  /** Premium-request multiplier when known (Copilot subscription billing). */
  multiplier: number | null;
}

/** Connection status; the token itself never leaves the server. */
export interface CopilotConnectionDTO {
  connected: boolean;
  login: string | null;
  modelId: string | null;
}
