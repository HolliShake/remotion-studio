import type { GithubAccountStore } from '@/modules/ai-settings/application/ports';
import type { CopilotConnectionStore } from '@/modules/copilot/application/ports';
import {
  SIMULATED_COPILOT_TOKEN,
  isSimulatedCopilotConnection,
} from '@/modules/copilot/domain/simulation';

export const resolveCopilotRuntimeConnection = async (
  userId: string,
  deps: {
    connections: CopilotConnectionStore;
    githubAccounts: GithubAccountStore;
  },
): Promise<{ token: string; modelId: string | null } | null> => {
  const connection = await deps.connections.findByUser(userId);
  if (!connection) return null;
  if (isSimulatedCopilotConnection(connection.login)) {
    return { token: SIMULATED_COPILOT_TOKEN, modelId: connection.modelId };
  }

  const githubAccount = await deps.githubAccounts.findByUser(userId);
  if (!githubAccount) return null;

  return {
    token: githubAccount.accessToken?.trim() || connection.decryptToken(),
    modelId: connection.modelId,
  };
};
