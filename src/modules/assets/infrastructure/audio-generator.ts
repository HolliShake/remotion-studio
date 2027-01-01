import type { AudioGenerator, AudioGeneratorInfo } from '../application/ports';
import { env } from '@/env';
import { logger } from '@/server/logger';

/**
 * Text-to-speech through an OpenAI-compatible /audio/speech endpoint
 * (OpenAI, LM Studio, Kokoro-FastAPI, …).
 */
export const createTtsAudioGenerator = (): AudioGenerator => {
  const configured =
    Boolean(env.AUDIO_TTS_BASE_URL) &&
    Boolean(env.AUDIO_TTS_API_KEY) &&
    Boolean(env.AUDIO_TTS_MODEL);

  const info: AudioGeneratorInfo = {
    provider: 'openai',
    model: env.AUDIO_TTS_MODEL,
    voice: env.AUDIO_TTS_VOICE,
  };

  return {
    name: 'openai-compatible-tts',
    configured,
    info,
    detail: configured
      ? `OpenAI-compatible endpoint ${env.AUDIO_TTS_BASE_URL}`
      : 'Set AUDIO_TTS_BASE_URL, AUDIO_TTS_API_KEY and AUDIO_TTS_MODEL to use it.',

    async generate(request, signal) {
      const baseUrl = env.AUDIO_TTS_BASE_URL;
      const apiKey = env.AUDIO_TTS_API_KEY;
      if (!baseUrl || !apiKey) {
        throw new Error('The audio provider is not configured.');
      }
      const response = await fetch(
        new URL('audio/speech', baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`),
        {
          method: 'POST',
          signal,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: request.model ?? env.AUDIO_TTS_MODEL,
            voice: request.voice ?? env.AUDIO_TTS_VOICE,
            input: request.text.slice(0, 4000),
            response_format: 'mp3',
            ...(request.speed !== undefined ? { speed: request.speed } : {}),
          }),
        },
      );
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        logger.warn({ status: response.status, body: body.slice(0, 200) }, 'TTS request failed');
        throw new Error(`The audio provider returned ${response.status}.`);
      }
      const buffer = new Uint8Array(await response.arrayBuffer());
      // The duration is probed when the asset is inspected at save time.
      return { bytes: buffer, mimeType: 'audio/mpeg', durationMs: null };
    },
  };
};
