import type { ModelInfo } from '@github/copilot-sdk';
import type { CopilotModelDTO } from '../domain/copilot';
import type { CopilotTokenInspector, CopilotTokenInspection } from '../application/ports';

export type { CopilotTokenInspection };

const withTimeout = async <T>(promise: Promise<T>, ms: number, message: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const toModelDTO = (model: ModelInfo): CopilotModelDTO => ({
  id: model.id,
  name: model.name,
  provider: model.provider?.id ?? null,
  vision: model.capabilities?.supports?.vision === true,
  reasoningEffort: model.capabilities?.supports?.reasoningEffort === true,
  maxContextWindowTokens: model.capabilities?.limits?.max_context_window_tokens ?? null,
  policyState: model.policy?.state ?? null,
  multiplier: model.billing?.multiplier ?? null,
});

/**
 * Verifies a GitHub token against the Copilot runtime and returns the login
 * plus every model the token's Copilot subscription can use — discovered
 * live, never hardcoded. Also used by /api/copilot/models to refresh the
 * list while connected.
 */
export const inspectCopilotToken = async (
  token: string,
  timeoutMs = 30_000,
): Promise<CopilotTokenInspection> => {
  // Imported lazily: the Copilot SDK's native runtime is a >150 MB binary
  // that deployments without the Copilot integration do not ship at all, so
  // it must only be loaded when a Copilot token is actually inspected.
  const { CopilotClient } = await import('@github/copilot-sdk');
  const client = new CopilotClient({ gitHubToken: token });
  try {
    await withTimeout(client.start(), timeoutMs, 'Connecting to GitHub Copilot timed out.');
    const [auth, models] = await Promise.all([
      withTimeout(client.getAuthStatus(), timeoutMs, 'The auth status request timed out.'),
      withTimeout(client.listModels(), timeoutMs, 'Listing the subscription models timed out.'),
    ]);
    if (!auth.isAuthenticated) {
      throw new Error(
        auth.statusMessage?.trim() ||
          'This token is not authenticated with GitHub Copilot. Check the token and its Copilot access.',
      );
    }
    const login = auth.login?.trim();
    if (!login) throw new Error('GitHub did not report a login for this token.');
    return {
      login,
      models: models.map((model) => toModelDTO(model)).sort((a, b) => a.name.localeCompare(b.name)),
    };
  } finally {
    await client.stop().catch(() => undefined);
  }
};

/** The application-facing port implementation. */
export const createCopilotTokenInspector = (): CopilotTokenInspector => ({
  inspect: (token: string) => inspectCopilotToken(token),
});
