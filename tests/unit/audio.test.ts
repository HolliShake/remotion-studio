import { describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BadRequestError } from '@/shared/errors';
import {
  effectiveTrackAudio,
  validateTrackVolume,
  type TrackState,
} from '@/modules/timeline/domain/track';
import { createWaveformComputer } from '@/modules/assets/infrastructure/asset-store';
import {
  createTtsAudioGenerator,
  isTtsAudioConfigured,
} from '@/modules/assets/infrastructure/audio-generator';
import { QvacTtsClient } from '@/modules/assets/infrastructure/qvac-tts-client';

const track = (overrides: Partial<TrackState>): TrackState => ({
  id: crypto.randomUUID(),
  sceneId: 'scene-1',
  type: 'video',
  title: 'Video 1',
  position: 0,
  muted: false,
  volume: 100,
  solo: false,
  locked: false,
  transition: null,
  ...overrides,
});

describe('effectiveTrackAudio (Kdenlive mixer semantics)', () => {
  it('passes fader gain through when nothing is muted or soloed', () => {
    const video = track({ volume: 80 });
    const audio = track({ type: 'audio', volume: 120 });
    const result = effectiveTrackAudio([video, audio]);
    expect(result.get(video.id)).toEqual({ gain: 0.8, muted: false });
    expect(result.get(audio.id)).toEqual({ gain: 1.2, muted: false });
  });

  it('mutes a muted track regardless of gain', () => {
    const video = track({ muted: true, volume: 100 });
    expect(effectiveTrackAudio([video]).get(video.id)).toEqual({ gain: 0, muted: true });
  });

  it('solo silences every other track, video tracks included', () => {
    const soloed = track({ solo: true });
    const otherVideo = track({});
    const otherAudio = track({ type: 'audio' });
    const result = effectiveTrackAudio([soloed, otherVideo, otherAudio]);
    expect(result.get(soloed.id)).toEqual({ gain: 1, muted: false });
    expect(result.get(otherVideo.id)).toEqual({ gain: 0, muted: true });
    expect(result.get(otherAudio.id)).toEqual({ gain: 0, muted: true });
  });

  it('solo wins over an individual mute on the soloed track', () => {
    const soloedButMuted = track({ solo: true, muted: true });
    expect(effectiveTrackAudio([soloedButMuted]).get(soloedButMuted.id)).toEqual({
      gain: 0,
      muted: true,
    });
  });
});

describe('validateTrackVolume', () => {
  it('accepts integers between 0 and 150', () => {
    expect(validateTrackVolume(0)).toBe(0);
    expect(validateTrackVolume(100)).toBe(100);
    expect(validateTrackVolume(150)).toBe(150);
  });

  it('rejects out-of-range and fractional values', () => {
    expect(() => validateTrackVolume(-1)).toThrow(BadRequestError);
    expect(() => validateTrackVolume(151)).toThrow(BadRequestError);
    expect(() => validateTrackVolume(99.5)).toThrow(BadRequestError);
  });
});

/** A minimal 16-bit mono PCM WAV at 8 kHz for `seconds`. */
import { sineWav } from '../helpers/wav';

describe('waveform peaks', () => {
  it('decodes a WAV into peaks scaled by amplitude', async () => {
    const peaks = await createWaveformComputer().compute(sineWav(1, 0.8));
    expect(peaks).not.toBeNull();
    expect(peaks!.length).toBeGreaterThanOrEqual(24); // ~25 peaks per second
    expect(peaks!.length).toBeLessThanOrEqual(27);
    expect(Math.max(...peaks!)).toBeGreaterThan(0.5); // loud sine
    expect(Math.max(...peaks!)).toBeLessThanOrEqual(1);
  });

  it('returns null for undecodable bytes', async () => {
    const peaks = await createWaveformComputer().compute(new Uint8Array(64).fill(0x7f));
    expect(peaks).toBeNull();
  });
});

describe('QVAC Chatterbox TTS adapter', () => {
  const settings = (
    modelDir: string,
  ): NonNullable<Parameters<typeof createTtsAudioGenerator>[0]> => ({
    AUDIO_TTS_PROVIDER: 'qvac-ggml',
    AUDIO_TTS_BASE_URL: undefined,
    AUDIO_TTS_API_KEY: undefined,
    AUDIO_TTS_MODEL: 'unused-by-qvac',
    AUDIO_TTS_VOICE: 'unused-by-qvac',
    QVAC_TTS_MODEL_DIR: modelDir,
    QVAC_TTS_REFERENCE_AUDIO: undefined,
    QVAC_TTS_LANGUAGE: 'en',
    QVAC_TTS_USE_GPU: false,
  });

  it('requires both local GGUF model files before advertising audio generation', async () => {
    const modelDir = await mkdtemp(path.join(tmpdir(), 'qvac-model-test-'));
    const config = settings(modelDir);
    try {
      expect(isTtsAudioConfigured(config)).toBe(false);
      await writeFile(path.join(modelDir, 'chatterbox-t3-turbo.gguf'), '');
      expect(isTtsAudioConfigured(config)).toBe(false);
      await writeFile(path.join(modelDir, 'chatterbox-s3gen.gguf'), '');
      expect(isTtsAudioConfigured(config)).toBe(false);
      await writeFile(path.join(modelDir, 'chatterbox-t3-turbo.gguf'), 'model');
      await writeFile(path.join(modelDir, 'chatterbox-s3gen.gguf'), 'model');
      expect(isTtsAudioConfigured(config)).toBe(true);
    } finally {
      await rm(modelDir, { recursive: true, force: true });
    }
  });

  it('uses the QVAC synthesis bridge and returns its WAV and measured duration', async () => {
    const modelDir = await mkdtemp(path.join(tmpdir(), 'qvac-model-test-'));
    await writeFile(path.join(modelDir, 'chatterbox-t3-turbo.gguf'), 'model');
    await writeFile(path.join(modelDir, 'chatterbox-s3gen.gguf'), 'model');
    const config = settings(modelDir);
    let capturedOptions: unknown;
    let capturedText: string | undefined;
    const synthesize = async (options: unknown, text: string) => {
      capturedOptions = options;
      capturedText = text;
      return { bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46]), durationMs: 1250 };
    };
    try {
      const generator = createTtsAudioGenerator(config, fetch, synthesize);
      const result = await generator.generate(
        { text: 'Hello from Chatterbox.', sceneTitle: 'Intro', itemPrompt: 'Hello.' },
        new AbortController().signal,
      );

      expect(generator.configured).toBe(true);
      expect(generator.name).toBe('qvac-chatterbox-turbo');
      expect(capturedOptions).toEqual({
        modelDir,
        referenceAudio: undefined,
        language: 'en',
        useGpu: false,
      });
      expect(capturedText).toBe('Hello from Chatterbox.');
      expect(result.mimeType).toBe('audio/wav');
      expect(result.bytes).toEqual(new Uint8Array([0x52, 0x49, 0x46, 0x46]));
      expect(result.durationMs).toBe(1250);
    } finally {
      await rm(modelDir, { recursive: true, force: true });
    }
  });

  it('surfaces helper startup errors to the audio job', async () => {
    const modelDir = await mkdtemp(path.join(tmpdir(), 'qvac-empty-models-'));
    const client = new QvacTtsClient({
      modelDir,
      language: 'en',
      useGpu: false,
    });
    try {
      await expect(client.synthesize('Hello.', new AbortController().signal)).rejects.toThrow(
        'Missing Chatterbox model files',
      );
    } finally {
      await client.stop();
      await rm(modelDir, { recursive: true, force: true });
    }
  });

  it('preserves the OpenAI-compatible MP3 request and bearer authentication', async () => {
    let capturedInit: RequestInit | undefined;
    const fetcher: typeof fetch = async (_input, init) => {
      capturedInit = init;
      return new Response(new Uint8Array([1, 2, 3]), {
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    };
    const generator = createTtsAudioGenerator(
      {
        ...settings('/does-not-exist'),
        AUDIO_TTS_PROVIDER: 'openai-compatible',
        AUDIO_TTS_BASE_URL: 'https://tts.example/v1/',
        AUDIO_TTS_API_KEY: 'test-key',
        AUDIO_TTS_MODEL: 'test-model',
        AUDIO_TTS_VOICE: 'alloy',
      },
      fetcher,
    );

    const result = await generator.generate(
      {
        text: 'Keep existing behavior.',
        sceneTitle: 'Intro',
        itemPrompt: 'Keep existing behavior.',
      },
      new AbortController().signal,
    );

    expect(new Headers(capturedInit?.headers).get('Authorization')).toBe('Bearer test-key');
    expect(JSON.parse(String(capturedInit?.body))).toEqual({
      model: 'test-model',
      voice: 'alloy',
      input: 'Keep existing behavior.',
      response_format: 'mp3',
    });
    expect(result.mimeType).toBe('audio/mpeg');
  });
});
