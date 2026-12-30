'use strict';

/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('bare-fs');
const process = require('bare-process');
const stdio = require('bare-stdio');
const TTSGgml = require('@qvac/tts-ggml');
const { setLogger, releaseLogger } = require('@qvac/tts-ggml/addonLogging');

const send = (message) => stdio.out.write(`${JSON.stringify(message)}\n`);
const modelDir = process.env.QVAC_TTS_MODEL_DIR;
const outputDir = process.env.QVAC_TTS_OUTPUT_DIR;
const modelFiles = ['chatterbox-t3-turbo.gguf', 'chatterbox-s3gen.gguf'];
let model;
let inputBuffer = '';
let activeJob;
let jobs = Promise.resolve();

const writeWav = (chunks, sampleRate, outputPath) => {
  const sampleCount = chunks.reduce((total, chunk) => total + chunk.length, 0);
  if (sampleCount === 0) throw new Error('Chatterbox produced no audio samples.');
  const dataLength = sampleCount * 2;
  const bytes = new Uint8Array(44 + dataLength);
  const view = new DataView(bytes.buffer);
  const tag = (offset, value) => {
    for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i);
  };

  tag(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      view.setInt16(offset, chunk[i], true);
      offset += 2;
    }
  }
  fs.writeFileSync(outputPath, bytes);
  return sampleCount;
};

const synthesize = async ({ id, text }) => {
  const controller = new AbortController();
  activeJob = { id, controller };
  try {
    const response = await model.run({
      input: text,
      type: 'text',
      signal: controller.signal,
    });
    const chunks = [];
    let sampleRate = 24000;
    await response
      .onUpdate((data) => {
        if (data?.outputArray?.length) chunks.push(new Int16Array(data.outputArray));
        if (data?.sampleRate) sampleRate = data.sampleRate;
      })
      .await();

    const outputPath = `${outputDir}/${id}.wav`;
    const samples = writeWav(chunks, sampleRate, outputPath);
    send({ type: 'result', id, sampleRate, samples });
  } catch (error) {
    send({ type: 'result', id, error: error?.message ?? String(error) });
  } finally {
    activeJob = undefined;
  }
};

const dispatch = (message) => {
  if (message?.type === 'cancel') {
    if (activeJob?.id === message.id) activeJob.controller.abort();
    return;
  }
  if (message?.type !== 'synthesize') return;
  jobs = jobs
    .then(() => synthesize(message))
    .catch((error) => send({ type: 'result', id: message.id, error: error.message }));
};

stdio.in.on('data', (chunk) => {
  inputBuffer += chunk.toString();
  let newline;
  while ((newline = inputBuffer.indexOf('\n')) !== -1) {
    const line = inputBuffer.slice(0, newline);
    inputBuffer = inputBuffer.slice(newline + 1);
    if (!line) continue;
    try {
      dispatch(JSON.parse(line));
    } catch (error) {
      send({ type: 'error', error: error?.message ?? String(error) });
    }
  }
});

stdio.in.on('end', async () => {
  await jobs;
  if (model) await model.destroy();
  releaseLogger();
  Bare.exit(0);
});

const start = async () => {
  if (!modelDir || !outputDir) throw new Error('Model and output directories are required.');
  const missing = modelFiles.filter((file) => !fs.existsSync(`${modelDir}/${file}`));
  if (missing.length) {
    throw new Error(`Missing Chatterbox model files in ${modelDir}: ${missing.join(', ')}`);
  }

  setLogger((priority, message) => {
    if (priority <= 1) stdio.err.write(`[Chatterbox] ${message}\n`);
  });

  model = new TTSGgml({
    engine: TTSGgml.ENGINE_CHATTERBOX,
    files: { modelDir },
    ...(process.env.QVAC_TTS_REFERENCE_AUDIO
      ? { referenceAudio: process.env.QVAC_TTS_REFERENCE_AUDIO }
      : {}),
    config: {
      language: process.env.QVAC_TTS_LANGUAGE || 'en',
      useGPU: process.env.QVAC_TTS_USE_GPU === 'true',
    },
    logger: {
      debug() {},
      info() {},
      warn() {},
      error() {},
    },
  });
  await model.load();
  send({ type: 'ready' });
};

start().catch((error) => {
  stdio.out.write(
    `${JSON.stringify({ type: 'startup-error', error: error?.message ?? String(error) })}\n`,
    () => {
      releaseLogger();
      Bare.exit(1);
    },
  );
});
