import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import type { AiProvider } from '@/modules/ai-settings/domain/ai-settings';
import { createModelAgentRuntime } from './model-agent-runtime';

/**
 * Credential-login users bring their own key for one of the four supported
 * providers; the model instance comes from the matching AI SDK package.
 */
export const createProviderAgentRuntime = (options: {
  provider: AiProvider;
  apiKey: string;
  model: string;
}) => {
  switch (options.provider) {
    case 'anthropic': {
      const anthropic = createAnthropic({ apiKey: options.apiKey });
      return createModelAgentRuntime({ name: 'anthropic', model: anthropic(options.model) });
    }
    case 'openai': {
      const openai = createOpenAI({ apiKey: options.apiKey });
      return createModelAgentRuntime({ name: 'openai', model: openai(options.model) });
    }
    case 'deepseek': {
      const deepseek = createDeepSeek({ apiKey: options.apiKey });
      return createModelAgentRuntime({ name: 'deepseek', model: deepseek(options.model) });
    }
    case 'gemini': {
      const google = createGoogleGenerativeAI({ apiKey: options.apiKey });
      return createModelAgentRuntime({ name: 'gemini', model: google(options.model) });
    }
  }
};
