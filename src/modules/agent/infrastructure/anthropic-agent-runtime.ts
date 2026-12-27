import { createAnthropic } from '@ai-sdk/anthropic';
import { env } from '@/env';
import { createModelAgentRuntime } from './model-agent-runtime';

/**
 * Anthropic adapter, now a thin wrapper over the shared AI SDK loop.
 * Server env keys are only a fallback; users normally bring their own key.
 */
export const createAnthropicAgentRuntime = () => {
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error(
      'ANTHROPIC_API_KEY is not set. Configure the Anthropic adapter or pick another AGENT_RUNTIME.',
    );
  }
  const anthropic = createAnthropic({ apiKey });
  return createModelAgentRuntime({ name: 'anthropic', model: anthropic(env.ANTHROPIC_MODEL) });
};
