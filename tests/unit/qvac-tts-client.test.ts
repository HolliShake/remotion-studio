import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type ClientModule = typeof import('@/modules/assets/infrastructure/qvac-tts-client');

/** The env schema snapshots process.env when it loads, so each case loads the client afresh. */
const freshClient = async (): Promise<ClientModule> => {
  vi.resetModules();
  return import('@/modules/assets/infrastructure/qvac-tts-client');
};

let sandbox = '';

/** A stand-in for scripts/qvac-tts-worker.mjs: writes a WAV and answers like the real worker. */
const fakeWorker = (source: string): string => {
  const workerPath = path.join(sandbox, 'scripts', 'qvac-tts-worker.mjs');
  fs.mkdirSync(path.dirname(workerPath), { recursive: true });
  fs.writeFileSync(workerPath, source);
  // The client checks that the SDK is installed next to the worker script.
  const sdkDir = path.join(sandbox, 'node_modules', '@qvac', 'sdk');
  fs.mkdirSync(sdkDir, { recursive: true });
  fs.writeFileSync(path.join(sdkDir, 'package.json'), '{"name":"@qvac/sdk"}');
  return workerPath;
};

beforeEach(async () => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-client-'));
  delete process.env.QVAC_TTS_WORKER_PATH;
  delete process.env.AUDIO_TTS_PROVIDER;
  vi.resetModules();
});

afterEach(() => {
  delete process.env.QVAC_TTS_WORKER_PATH;
  delete process.env.AUDIO_TTS_PROVIDER;
  fs.rmSync(sandbox, { recursive: true, force: true });
});

describe('resolveWorkerPath', () => {
  it('finds the worker script below a directory and honours the env override', async () => {
    const nested = path.join(sandbox, 'a', 'b');
    fs.mkdirSync(nested, { recursive: true });
    const workerPath = path.join(sandbox, 'scripts', 'qvac-tts-worker.mjs');
    fs.mkdirSync(path.dirname(workerPath), { recursive: true });
    fs.writeFileSync(workerPath, '');

    expect((await freshClient()).resolveWorkerPath(nested)).toBe(workerPath);

    const override = path.join(sandbox, 'custom-worker.mjs');
    fs.writeFileSync(override, '');
    process.env.QVAC_TTS_WORKER_PATH = override;
    expect((await freshClient()).resolveWorkerPath(nested)).toBe(override);
  });
});

describe('createQvacTtsAudioGenerator', () => {
  /** Runs `check` with the process inside the fake checkout, so the worker lookup starts there. */
  const inSandbox = async (check: () => Promise<void>): Promise<void> => {
    const cwd = process.cwd();
    process.chdir(sandbox);
    try {
      await check();
    } finally {
      process.chdir(cwd);
    }
  };

  it('is not configured when the worker script is missing', async () => {
    await inSandbox(async () => {
      const generator = (await freshClient()).createQvacTtsAudioGenerator();
      expect(generator.configured).toBe(false);
      expect(generator.detail).toMatch(/worker script/);
      expect(generator.info).toMatchObject({ provider: 'qvac', engine: 'supertonic' });
    });
  });

  it('is not configured when @qvac/sdk is not installed', async () => {
    fakeWorker('');
    await inSandbox(async () => {
      expect((await freshClient()).createQvacTtsAudioGenerator().configured).toBe(true);
      fs.rmSync(path.join(sandbox, 'node_modules'), { recursive: true, force: true });
      const missing = (await freshClient()).createQvacTtsAudioGenerator();
      expect(missing.configured).toBe(false);
      expect(missing.detail).toMatch(/@qvac\/sdk/);
    });
  });

  it('spawns the worker with Node, sends the request and returns the WAV', async () => {
    const workerPath = fakeWorker(`
      import fs from 'node:fs';
      let input = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => (input += chunk));
      process.stdin.on('end', () => {
        const request = JSON.parse(input);
        fs.writeFileSync(request.outputPath, Buffer.from('RIFF-fake-wav'));
        process.stdout.write(JSON.stringify({ ok: true, sampleRate: 24000, samples: 24000, durationMs: 1000 }) + '\\n');
      });
    `);
    process.env.QVAC_TTS_WORKER_PATH = workerPath;
    const generator = (await freshClient()).createQvacTtsAudioGenerator();
    const audio = await generator.generate(
      { text: 'Hello', sceneTitle: '', itemPrompt: '' },
      new AbortController().signal,
    );
    expect(audio.mimeType).toBe('audio/wav');
    expect(audio.durationMs).toBe(1000);
    expect(Buffer.from(audio.bytes).toString('latin1')).toBe('RIFF-fake-wav');
    expect(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('studio-tts-'))).toEqual(
      [],
    );
  });

  it('reports the worker error message', async () => {
    const workerPath = fakeWorker(
      "process.stdout.write(JSON.stringify({ ok: false, error: 'model file not found' }) + '\\n'); process.exit(1);",
    );
    process.env.QVAC_TTS_WORKER_PATH = workerPath;
    const generator = (await freshClient()).createQvacTtsAudioGenerator();
    await expect(
      generator.generate(
        { text: 'Hello', sceneTitle: '', itemPrompt: '' },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/model file not found/);
  });

  it('cancels the worker when the signal aborts', async () => {
    const workerPath = fakeWorker('setInterval(() => {}, 1000);');
    process.env.QVAC_TTS_WORKER_PATH = workerPath;
    const generator = (await freshClient()).createQvacTtsAudioGenerator();
    const controller = new AbortController();
    const pending = generator.generate(
      { text: 'Hello', sceneTitle: '', itemPrompt: '' },
      controller.signal,
    );
    setTimeout(() => controller.abort(), 300);
    await expect(pending).rejects.toThrow();
  });
});

describe('provider selection', () => {
  it('prefers the OpenAI-compatible endpoint when configured, otherwise the local engine', async () => {
    process.env.AUDIO_TTS_PROVIDER = 'qvac';
    expect((await freshClient()).createAudioGenerator().name).toBe('qvac-local-tts');

    process.env.AUDIO_TTS_PROVIDER = 'openai';
    expect((await freshClient()).createAudioGenerator().name).toBe('openai-compatible-tts');

    // "auto": the endpoint when it is fully configured, the local engine otherwise.
    delete process.env.AUDIO_TTS_PROVIDER;
    expect((await freshClient()).createAudioGenerator().name).toBe('qvac-local-tts');
    process.env.AUDIO_TTS_BASE_URL = 'https://tts.example/v1';
    process.env.AUDIO_TTS_API_KEY = 'key';
    expect((await freshClient()).createAudioGenerator().name).toBe('openai-compatible-tts');
    delete process.env.AUDIO_TTS_BASE_URL;
    delete process.env.AUDIO_TTS_API_KEY;
  });
});
