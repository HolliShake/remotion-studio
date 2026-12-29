import { BadRequestError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import {
  SIMULATED_COPILOT_LOGIN,
  SIMULATED_COPILOT_TOKEN,
  isSimulatedCopilotConnection,
} from '../domain/simulation';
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
  (deps: {
    connections: CopilotConnectionStore;
    cipher: CopilotTokenCipher;
    /** Whether the server runs the simulated Copilot subscription. */
    simulation: { enabled: boolean };
  }) =>
  async (actor: Actor, modelId: string | null): Promise<void> => {
    const row = await deps.connections.findByUser(actor.userId);
    if (!row) {
      // With the simulated subscription, choosing a model IS connecting: a
      // simulated connection row is created that the runtime picks up.
      if (!deps.simulation.enabled) {
        throw new BadRequestError('Connect GitHub Copilot before choosing a model.');
      }
      await deps.connections.save({
        userId: actor.userId,
        login: SIMULATED_COPILOT_LOGIN,
        tokenEncrypted: deps.cipher.encrypt(SIMULATED_COPILOT_TOKEN),
        modelId: modelId && modelId.trim() ? modelId : null,
      });
      return;
    }
    if (isSimulatedCopilotConnection(row.login) && !deps.simulation.enabled) {
      throw new BadRequestError(
        'The simulated Copilot subscription is not enabled on this server. Disconnect it first.',
      );
    }
    await deps.connections.setModel(actor.userId, modelId && modelId.trim() ? modelId : null);
  };
