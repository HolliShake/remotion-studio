import { statSync } from 'node:fs';
import path from 'node:path';
import type { AudioGenerationCapability, AudioGenerator } from '../application/ports';
import { env } from '@/env';
import { logger } from '@/server/logger';
import { stopQvacTtsHelper, synthesizeWithQvac, type QvacTtsOptions } from './qvac-tts-client';

type TtsAudioSettings = Pick<
  typeof env,
  | 'AUDIO_TTS_PROVIDER'
  | 'AUDIO_TTS_BASE_URL'
  | 'AUDIO_TTS_API_KEY'
  | 'AUDIO_TTS_MODEL'
  | 'AUDIO_TTS_VOICE'
  | 'QVAC_TTS_MODEL_DIR'
  | 'QVAC_TTS_REFERENCE_AUDIO'
  | 'QVAC_TTS_LANGUAGE'
  | 'QVAC_TTS_USE_GPU'
>;

const chatterboxFiles = ['chatterbox-t3-turbo.gguf', 'chatterbox-s3gen.gguf'];

export const isTtsAudioConfigured = (settings: TtsAudioSettings = env): boolean => {
  if (settings.AUDIO_TTS_PROVIDER === 'qvac-ggml') {
    const modelDir = path.resolve(settings.QVAC_TTS_MODEL_DIR);
    return chatterboxFiles.every((file) => {
      const stats = statSync(path.join(modelDir, file), { throwIfNoEntry: false });
      return Boolean(stats?.isFile() && stats.size > 0);
    });
  }
  return Boolean(
    settings.AUDIO_TTS_BASE_URL && settings.AUDIO_TTS_API_KEY && settings.AUDIO_TTS_MODEL,
  );
};

export const getTtsAudioCapability = (
  settings: TtsAudioSettings = env,
): AudioGenerationCapability => ({
  available: isTtsAudioConfigured(settings),
  provider:
    settings.AUDIO_TTS_PROVIDER === 'qvac-ggml'
      ? 'qvac-chatterbox-turbo (local)'
      : 'openai-compatible-tts',
});

const qvacOptions = (settings: TtsAudioSettings): QvacTtsOptions => ({
  modelDir: settings.QVAC_TTS_MODEL_DIR,
  referenceAudio: settings.QVAC_TTS_REFERENCE_AUDIO,
  language: settings.QVAC_TTS_LANGUAGE,
  useGpu: settings.QVAC_TTS_USE_GPU,
});

/**
 * Text-to-speech through an OpenAI-compatible service or QVAC Chatterbox Turbo.
 * The QVAC engine runs in a persistent Bare helper because its native addon is
 * not compatible with this app's Node.js worker.
 */
export const createTtsAudioGenerator = (
  settings: TtsAudioSettings = env,
  fetcher: typeof fetch = fetch,
  synthesizeQvac = synthesizeWithQvac,
): AudioGenerator => {
  const isQvac = settings.AUDIO_TTS_PROVIDER === 'qvac-ggml';

  return {
    name: isQvac ? 'qvac-chatterbox-turbo' : 'openai-compatible-tts',
    configured: isTtsAudioConfigured(settings),

    async generate(request, signal) {
      if (isQvac) {
        if (!isTtsAudioConfigured(settings)) {
          throw new Error(
            'Chatterbox Turbo models are missing. Run `npm run tts:models:download` or set QVAC_TTS_MODEL_DIR to a directory containing both required GGUF files.',
          );
        }
        const result = await synthesizeQvac(
          qvacOptions(settings),
          request.text.slice(0, 4000),
          signal,
        );
        return { ...result, mimeType: 'audio/wav' };
      }

      const baseUrl = settings.AUDIO_TTS_BASE_URL;
      if (!baseUrl || !settings.AUDIO_TTS_API_KEY || !settings.AUDIO_TTS_MODEL) {
        throw new Error('The audio provider is not configured.');
      }
      const headers = new Headers({
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.AUDIO_TTS_API_KEY}`,
      });
      const response = await fetcher(
        new URL('audio/speech', baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`),
        {
          method: 'POST',
          signal,
          headers,
          body: JSON.stringify({
            model: settings.AUDIO_TTS_MODEL,
            voice: settings.AUDIO_TTS_VOICE,
            input: request.text.slice(0, 4000),
            response_format: 'mp3',
          }),
        },
      );
      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        logger.warn(
          { status: response.status, body: errorBody.slice(0, 200) },
          'TTS request failed',
        );
        throw new Error(`The audio provider returned ${response.status}.`);
      }
      return {
        bytes: new Uint8Array(await response.arrayBuffer()),
        mimeType: 'audio/mpeg',
        durationMs: 0,
      };
    },
  };
};

export const stopTtsAudioGenerator = stopQvacTtsHelper;
