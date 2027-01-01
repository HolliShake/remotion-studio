import { BadRequestError } from '@/shared/errors';
import type { AiProvider, ProviderModelDTO } from '../domain/ai-settings';
import type { ProviderModelLister } from '../application/ports';

/**
 * Discovers a provider's models live with the user's own key, so the app
 * never hardcodes model names that drift out of date:
 * - anthropic: GET /v1/models (x-api-key)
 * - openai:    GET /v1/models (Bearer)
 * - deepseek:  GET /models (Bearer)
 * - gemini:    GET /v1beta/models (key query param)
 */
const ENDPOINTS: Record<AiProvider, (apiKey: string) => { url: string; init: RequestInit }> = {
  anthropic: (apiKey) => ({
    url: 'https://api.anthropic.com/v1/models?limit=100',
    init: { headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } },
  }),
  openai: (apiKey) => ({
    url: 'https://api.openai.com/v1/models',
    init: { headers: { Authorization: `Bearer ${apiKey}` } },
  }),
  deepseek: (apiKey) => ({
    url: 'https://api.deepseek.com/models',
    init: { headers: { Authorization: `Bearer ${apiKey}` } },
  }),
  gemini: (apiKey) => ({
    url: `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
    init: {},
  }),
};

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

interface AnthropicModel {
  id: string;
  display_name?: string;
}
interface OpenAIModel {
  id: string;
}
interface GeminiModel {
  name: string;
  displayName?: string;
  supportedGenerationMethods?: string[];
}

export const createProviderModelLister = (): ProviderModelLister => ({
  async list(provider, apiKey) {
    if (apiKey.trim().length === 0) {
      throw new BadRequestError('Enter the API key first — models are listed with your own key.');
    }
    const { url, init } = ENDPOINTS[provider](apiKey.trim());
    const response = await withTimeout(
      fetch(url, { ...init, signal: AbortSignal.timeout(20_000) }),
      25_000,
      'The model list request timed out.',
    );
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 300);
      throw new BadRequestError(
        response.status === 401 || response.status === 403
          ? 'The API key was rejected. Check the key and the provider.'
          : `The provider returned ${response.status}. ${detail}`,
      );
    }
    const body: unknown = await response.json();
    let models: ProviderModelDTO[] = [];
    if (provider === 'anthropic') {
      const data = (body as { data?: AnthropicModel[] }).data ?? [];
      models = data.map((m) => ({ id: m.id, name: m.display_name ?? m.id }));
    } else if (provider === 'gemini') {
      const data = (body as { models?: GeminiModel[] }).models ?? [];
      models = data
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => ({ id: m.name.replace(/^models\//, ''), name: m.displayName ?? m.name }));
    } else {
      // openai and deepseek share the { data: [{ id }] } shape.
      const data = (body as { data?: OpenAIModel[] }).data ?? [];
      models = data.map((m) => ({ id: m.id, name: m.id }));
    }
    return models.sort((a, b) => a.id.localeCompare(b.id));
  },
});
