import type { Actor } from '@/shared/types';
import type {
  CopilotConnectionStore,
  CopilotTokenInspector,
} from '@/modules/copilot/application/ports';
import type { GithubAccountStore, McpTokenStore, ProviderConfigStore, TokenCipher } from './ports';
import type { AiSettingsDTO } from '../domain/ai-settings';

export interface AiSettingsDeps {
  githubAccounts: GithubAccountStore;
  copilotConnections: CopilotConnectionStore;
  inspector: CopilotTokenInspector;
  cipher: TokenCipher;
  providerConfigs: ProviderConfigStore;
  mcpTokens: McpTokenStore;
}

/**
 * The login-method policy, resolved from live state:
 * - A GitHub account (OAuth login) is *automatically* connected to Copilot:
 *   its access token is verified once and stored encrypted, so every model
 *   of the subscription becomes selectable — no manual connect step.
 * - Without a GitHub account the user picks a custom provider
 *   (anthropic, openai, deepseek, gemini) with their own key.
 */
export const getAiSettings =
  (deps: AiSettingsDeps) =>
  async (actor: Actor, githubOAuthConfigured: boolean): Promise<AiSettingsDTO> => {
    const githubAccount = await deps.githubAccounts.findByUser(actor.userId);
    const providerConfig = await deps.providerConfigs.findByUser(actor.userId);

    if (!githubAccount) {
      return {
        githubEnabled: githubOAuthConfigured,
        mode: 'custom',
        github: { connected: false, login: null, modelId: null, error: null },
        custom: providerConfig
          ? { provider: providerConfig.provider, model: providerConfig.model, hasKey: true }
          : { provider: null, model: null, hasKey: false },
      };
    }

    // GitHub user: keep the stored Copilot connection in sync with the
    // account's current token (first use and every re-login).
    const token = githubAccount.accessToken ?? '';
    let error: string | null = null;
    let connection = await deps.copilotConnections.findByUser(actor.userId);
    if (token && (!connection || connection.decryptToken() !== token)) {
      try {
        const inspection = await deps.inspector.inspect(token);
        await deps.copilotConnections.save({
          userId: actor.userId,
          login: inspection.login,
          tokenEncrypted: deps.cipher.encrypt(token),
          modelId: connection?.modelId ?? null,
        });
        connection = await deps.copilotConnections.findByUser(actor.userId);
      } catch (failure) {
        error =
          failure instanceof Error
            ? failure.message
            : 'The GitHub token could not be verified against Copilot.';
      }
    } else if (!token) {
      error = 'The GitHub account has no stored access token. Sign out and in again.';
    }

    return {
      githubEnabled: githubOAuthConfigured,
      mode: 'github',
      github: {
        connected: Boolean(connection) && error === null,
        login: connection?.login ?? null,
        modelId: connection?.modelId ?? null,
        error,
      },
      custom: providerConfig
        ? { provider: providerConfig.provider, model: providerConfig.model, hasKey: true }
        : { provider: null, model: null, hasKey: false },
    };
  };

/** The user's MCP token, created on first use. */
export const getOrCreateMcpToken =
  (deps: { mcpTokens: McpTokenStore; generate: () => string }) =>
  async (actor: Actor): Promise<{ token: string }> => {
    const existing = await deps.mcpTokens.findByUser(actor.userId);
    if (existing) return { token: existing.token };
    const token = deps.generate();
    await deps.mcpTokens.save(actor.userId, token);
    return { token };
  };
