import type { AudioGenerator } from '../application/ports';
import { env } from '@/env';
import { logger } from '@/server/logger';

/**
 * Text-to-speech through an OpenAI-compatible /audio/speech endpoint.
 * Which provider generates speech and music remains a configuration choice —
 * swap the adapter by implementing the AudioGenerator port.
 */
export const createTtsAudioGenerator = (): AudioGenerator => {
  const configured =
    Boolean(env.AUDIO_TTS_BASE_URL) &&
    Boolean(env.AUDIO_TTS_API_KEY) &&
    Boolean(env.AUDIO_TTS_MODEL);

  return {
    name: 'openai-compatible-tts',
    configured,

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
            model: env.AUDIO_TTS_MODEL,
            voice: env.AUDIO_TTS_VOICE,
            input: request.text.slice(0, 4000),
            response_format: 'mp3',
          }),
        },
      );
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        logger.warn({ status: response.status, body: body.slice(0, 200) }, 'TTS request failed');
        throw new Error(`The audio provider returned ${response.status}.`);
      }
      const buffer = new Uint8Array(await response.arrayBuffer());
      // mp3 duration is probed when the asset is inspected at save time.
      return { bytes: buffer, mimeType: 'audio/mpeg', durationMs: 0 };
    },
  };
};
