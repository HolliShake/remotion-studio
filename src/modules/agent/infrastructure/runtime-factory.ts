import type { AgentRuntime } from '../application/ports';
import { env } from '@/env';
import type { AiProvider } from '@/modules/ai-settings/domain/ai-settings';
import { SIMULATED_COPILOT_TOKEN } from '@/modules/copilot/domain/simulation';
import { createLocalAgentRuntime } from './local-agent-runtime';
import { createSimulatedCopilotRuntime } from './simulated-copilot-runtime';

export interface CopilotConnectionRuntime {
  token: string;
  model: string | null;
}

export interface ProviderConfigRuntime {
  provider: AiProvider;
  apiKey: string;
  model: string;
}

export interface RuntimeFactoryDeps {
  /**
   * Resolves the signed-in user's stored Copilot connection. The container
   * (and the worker) only return one for GitHub-login users — that is the
   * login-method policy enforced in a single place.
   */
  resolveCopilot(userId: string): Promise<CopilotConnectionRuntime | null>;
  /** Resolves a credential user's custom provider config, if saved. */
  resolveProvider(userId: string): Promise<ProviderConfigRuntime | null>;
}

/**
 * Picks the agent runtime for a generation job:
 * 1. GitHub-login users: their own Copilot connection (their token, their
 *    selected model) — connected automatically at sign-in. A stored
 *    simulated Copilot connection (offline subscription) runs the
 *    simulated Copilot chat runtime instead.
 * 2. Credential-login users: their saved custom provider key and model
 *    (anthropic, openai, deepseek or gemini).
 * 3. The environment configuration (AGENT_RUNTIME — including the
 *    simulated Copilot subscription, COPILOT_GITHUB_TOKEN, ANTHROPIC_API_KEY).
 * 4. The local template runtime, so the studio works without any key.
 */
export const createAgentRuntimeFactory =
  (deps: RuntimeFactoryDeps) =>
  async (userId: string): Promise<AgentRuntime> => {
    const connection = await deps.resolveCopilot(userId);
    if (connection) {
      if (connection.token === SIMULATED_COPILOT_TOKEN) {
        return createSimulatedCopilotRuntime({ model: connection.model ?? env.COPILOT_SIM_MODEL });
      }
      const { createCopilotAgentRuntime } = await import('./copilot-agent-runtime');
      return createCopilotAgentRuntime({
        gitHubToken: connection.token,
        model: connection.model,
      });
    }

    const providerConfig = await deps.resolveProvider(userId);
    if (providerConfig) {
      const { createProviderAgentRuntime } = await import('./provider-agent-runtime');
      return createProviderAgentRuntime(providerConfig);
    }

    const kind =
      env.AGENT_RUNTIME ??
      (env.COPILOT_GITHUB_TOKEN ? 'copilot' : env.ANTHROPIC_API_KEY ? 'anthropic' : 'local');
    switch (kind) {
      case 'copilot': {
        const { createCopilotAgentRuntime } = await import('./copilot-agent-runtime');
        return createCopilotAgentRuntime({ gitHubToken: env.COPILOT_GITHUB_TOKEN! });
      }
      case 'copilot-sim': {
        return createSimulatedCopilotRuntime({ model: env.COPILOT_SIM_MODEL });
      }
      case 'anthropic': {
        const { createAnthropicAgentRuntime } = await import('./anthropic-agent-runtime');
        return createAnthropicAgentRuntime();
      }
      default:
        return createLocalAgentRuntime();
    }
  };
