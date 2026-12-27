/** The custom AI providers a credential-login user can bring a key for. */
export type AiProvider = 'anthropic' | 'openai' | 'deepseek' | 'gemini';

export const AI_PROVIDERS: readonly AiProvider[] = ['anthropic', 'openai', 'deepseek', 'gemini'];

export const isAiProvider = (value: string): value is AiProvider =>
  (AI_PROVIDERS as readonly string[]).includes(value);

/** One model of a provider, discovered live with the user's key. */
export interface ProviderModelDTO {
  id: string;
  name: string;
}

/**
 * The login-method policy, in one shape the UI and the runtime share:
 * GitHub-login users get every Copilot model of their subscription,
 * credential-login users bring their own provider key.
 */
export interface AiSettingsDTO {
  /** Whether the server's GitHub OAuth app is configured. */
  githubEnabled: boolean;
  mode: 'github' | 'custom';
  github: {
    /** The Copilot runtime is usable with the GitHub account's token. */
    connected: boolean;
    login: string | null;
    modelId: string | null;
    /** Why the account's token cannot use Copilot, when it cannot. */
    error: string | null;
  };
  custom: {
    provider: AiProvider | null;
    model: string | null;
    /** The key is stored encrypted; only its presence is ever exposed. */
    hasKey: boolean;
  };
}
