#!/usr/bin/env node
/**
 * Local text-to-speech worker (QVAC, GGUF models).
 *
 * Runs as a plain Node.js child process of the studio — never bundled by
 * Next.js — so the QVAC SDK (and the Bare runtime it starts) stays out of the
 * web app's build. See `src/modules/assets/infrastructure/qvac-tts-client.ts`
 * for the side that spawns it.
 *
 * Protocol (one request per process):
 *   stdin  : one JSON object  { text, modelSrc, engine, language, voice, speed,
 *                               s3genModelSrc, referenceAudioSrc, outputPath }
 *   stdout : one JSON line    { ok: true, sampleRate, samples, durationMs, stats }
 *                            | { ok: false, error }
 *   stderr : human readable progress (model downloads, warnings)
 *
 * The synthesized audio is written to `outputPath` as a 16-bit mono WAV file.
 */
import fs from 'node:fs';
import path from 'node:path';

const emit = (value) => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};

const fail = (message) => {
  emit({ ok: false, error: message });
  process.exit(1);
};

const writeWav = (outputPath, samples, sampleRate) => {
  const dataLength = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataLength);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataLength, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32); // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataLength, 40);
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-32768, Math.min(32767, samples[i] | 0));
    buffer.writeInt16LE(sample, 44 + i * 2);
  }
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, buffer);
};

const readRequest = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) throw new Error('The worker received an empty request.');
  return JSON.parse(raw);
};

const main = async () => {
  const request = await readRequest();
  const text = typeof request.text === 'string' ? request.text.trim() : '';
  if (!text) throw new Error('The text to speak must not be empty.');
  if (typeof request.outputPath !== 'string' || request.outputPath.length === 0) {
    throw new Error('The worker needs an outputPath for the WAV file.');
  }

  let sdk;
  try {
    sdk = await import('@qvac/sdk');
  } catch (error) {
    throw new Error(
      'The local speech engine (@qvac/sdk) is not installed. Run `npm install` in the studio folder.',
      { cause: error },
    );
  }

  const engine = typeof request.engine === 'string' ? request.engine : 'supertonic';

  // `modelSrc` is either a path to a local .gguf file or the name of a model
  // in the QVAC registry (downloaded on first use, then cached).
  let modelSrc = request.modelSrc;
  if (typeof modelSrc !== 'string' || modelSrc.length === 0) {
    modelSrc = 'TTS_EN_SUPERTONIC_Q8_0';
  }
  if (!path.isAbsolute(modelSrc) && modelSrc.endsWith('.gguf')) {
    modelSrc = path.resolve(process.cwd(), modelSrc);
  } else if (sdk[modelSrc]) {
    modelSrc = sdk[modelSrc];
  }

  const modelConfig = { ttsEngine: engine, language: request.language ?? 'en' };
  if (typeof request.voice === 'string' && request.voice.length > 0) {
    modelConfig.voice = request.voice;
  }
  if (typeof request.speed === 'number' && Number.isFinite(request.speed)) {
    modelConfig.ttsSpeed = request.speed;
  }
  // Chatterbox needs its vocoder companion GGUF.
  if (typeof request.s3genModelSrc === 'string' && request.s3genModelSrc.length > 0) {
    modelConfig.s3genModelSrc = request.s3genModelSrc;
  }
  if (
    typeof request.referenceAudioSrc === 'string' &&
    request.referenceAudioSrc.length > 0
  ) {
    modelConfig.referenceAudioSrc = request.referenceAudioSrc;
  }

  const modelId = await sdk.loadModel({
    modelSrc,
    modelType: 'tts',
    modelConfig,
    onProgress: (progress) => {
      if (progress?.type === 'modelProgress' && typeof progress.percentage === 'number') {
        process.stderr.write(`model download ${Math.floor(progress.percentage)}%\n`);
      }
    },
  });

  try {
    const result = sdk.textToSpeech({ modelId, text, stream: false });
    const samples = await result.buffer;
    const sampleRate = (await result.sampleRate) ?? 44_100;
    const stats = await result.stats;
    if (!Array.isArray(samples) || samples.length === 0) {
      throw new Error('The speech engine produced no audio.');
    }
    writeWav(request.outputPath, samples, sampleRate);
    emit({
      ok: true,
      sampleRate,
      samples: samples.length,
      durationMs: Math.round((samples.length / sampleRate) * 1000),
      engine,
      stats: stats ?? null,
    });
  } finally {
    await sdk.unloadModel({ modelId }).catch(() => undefined);
  }
};

// The studio kills the child to cancel a job; make sure the engine is released.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(signal, () => {
    emit({ ok: false, error: 'Audio generation was cancelled.' });
    process.exit(2);
  });
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});
