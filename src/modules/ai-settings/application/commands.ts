import { BadRequestError, DomainError, NotFoundError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import { err, ok } from 'neverthrow';
import type { CommandResult } from '@/shared/result';
import { AI_PROVIDERS, isAiProvider, type AiProvider } from '../domain/ai-settings';
import type { GithubAccountStore, McpTokenStore, ProviderConfigStore, TokenCipher } from './ports';
import type { ProviderModelLister } from './ports';

export type SaveProviderConfigCommand = {
  provider: AiProvider;
  /** Omitted: keep the stored key and only change the model. */
  apiKey?: string;
  model: string;
};

/**
 * Saves a credential-login user's custom AI provider. The key is verified
 * live (one model-list call) before anything is stored, encrypted with the
 * same envelope as Copilot tokens.
 */
export const saveProviderConfig =
  (deps: {
    githubAccounts: GithubAccountStore;
    providerConfigs: ProviderConfigStore;
    lister: ProviderModelLister;
    cipher: TokenCipher;
  }) =>
  async (actor: Actor, cmd: SaveProviderConfigCommand): Promise<CommandResult<void>> => {
    try {
      // Policy: GitHub-login users use Copilot and never a custom provider.
      const githubAccount = await deps.githubAccounts.findByUser(actor.userId);
      if (githubAccount) {
        return err(
          new BadRequestError(
            'This account signs in with GitHub and uses Copilot models — no custom provider needed.',
          ),
        );
      }
      if (!isAiProvider(cmd.provider) || !AI_PROVIDERS.includes(cmd.provider)) {
        return err(
          new BadRequestError('The provider must be anthropic, openai, deepseek or gemini.'),
        );
      }
      if (cmd.model.trim().length === 0) {
        return err(new BadRequestError('Pick a model first.'));
      }
      if (cmd.apiKey !== undefined) {
        const key = cmd.apiKey.trim();
        if (key.length === 0) return err(new BadRequestError('The API key cannot be empty.'));
        // Verify the key against the provider before storing it.
        await deps.lister.list(cmd.provider, key);
        await deps.providerConfigs.save({
          userId: actor.userId,
          provider: cmd.provider,
          apiKeyEncrypted: deps.cipher.encrypt(key),
          model: cmd.model.trim(),
        });
      } else {
        const existing = await deps.providerConfigs.findByUser(actor.userId);
        if (!existing) return err(new NotFoundError('provider config'));
        if (existing.provider !== cmd.provider) {
          return err(new BadRequestError('Enter the API key to switch provider.'));
        }
        await deps.providerConfigs.setModel(actor.userId, cmd.model.trim());
      }
      return ok();
    } catch (error) {
      return err(error as DomainError);
    }
  };

export type DeleteProviderConfigCommand = Record<string, never>;

export const deleteProviderConfig =
  (deps: { providerConfigs: ProviderConfigStore }) =>
  async (actor: Actor): Promise<CommandResult<void>> => {
    await deps.providerConfigs.delete(actor.userId);
    return ok();
  };

/** Rotates the MCP token; connected clients must update it. */
export const regenerateMcpToken =
  (deps: { mcpTokens: McpTokenStore; generate: () => string }) =>
  async (actor: Actor): Promise<CommandResult<{ token: string }>> => {
    const token = deps.generate();
    await deps.mcpTokens.save(actor.userId, token);
    return ok({ token });
  };
