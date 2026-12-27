import { BadRequestError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import type { CopilotConnectionStore, CopilotTokenCipher, CopilotTokenInspector } from './ports';

export interface ConnectCopilotCommand {
  token: string;
}

/**
 * Connects the user's GitHub Copilot: the token is verified live against the
 * Copilot runtime (which also discovers every model of the subscription)
 * before anything is stored, encrypted at rest.
 */
export const connectCopilot =
  (deps: {
    connections: CopilotConnectionStore;
    cipher: CopilotTokenCipher;
    inspector: CopilotTokenInspector;
  }) =>
  async (
    actor: Actor,
    cmd: ConnectCopilotCommand,
  ): Promise<{ login: string; models: { id: string; name: string }[] }> => {
    const token = cmd.token.trim();
    if (token.length === 0 || !/^(gh[a-z]_)?[A-Za-z0-9_]+$/.test(token)) {
      throw new BadRequestError(
        'That does not look like a GitHub token (expected gho_/ghp_/github_pat_…).',
      );
    }
    const inspection = await deps.inspector.inspect(token).catch((error: unknown) => {
      // The Copilot runtime already explains why a token was refused.
      const message =
        error instanceof Error && error.message ? error.message : 'The token was rejected.';
      throw new BadRequestError(`GitHub Copilot rejected this token: ${message}`);
    });
    await deps.connections.save({
      userId: actor.userId,
      login: inspection.login,
      tokenEncrypted: deps.cipher.encrypt(token),
      modelId: null,
    });
    return {
      login: inspection.login,
      models: inspection.models.map((model) => ({ id: model.id, name: model.name })),
    };
  };

export const disconnectCopilot =
  (deps: { connections: CopilotConnectionStore }) =>
  async (actor: Actor): Promise<void> => {
    await deps.connections.delete(actor.userId);
  };

export const selectCopilotModel =
  (deps: { connections: CopilotConnectionStore }) =>
  async (actor: Actor, modelId: string | null): Promise<void> => {
    const row = await deps.connections.findByUser(actor.userId);
    if (!row) throw new BadRequestError('Connect GitHub Copilot before choosing a model.');
    await deps.connections.setModel(actor.userId, modelId && modelId.trim() ? modelId : null);
  };
