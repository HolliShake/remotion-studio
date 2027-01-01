import { spawn } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AudioGenerator, AudioGeneratorInfo } from '../application/ports';
import { createTtsAudioGenerator } from './audio-generator';
import { env } from '@/env';
import { logger } from '@/server/logger';

const WORKER_FILE = path.join('scripts', 'qvac-tts-worker.mjs');
/** Registry model the worker downloads when no local GGUF is configured. */
export const DEFAULT_QVAC_MODEL = 'TTS_EN_SUPERTONIC_Q8_0';

const abortError = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new Error('Audio generation was cancelled.');

/**
 * Locates the worker script without `require.resolve`: this file is compiled
 * into a Next.js server bundle, where `require.resolve` does not return a
 * filesystem path. The studio is always started from its project root
 * (`next dev`, `next start`, the system launcher), so walking up from the
 * working directory finds `scripts/qvac-tts-worker.mjs`; the
 * QVAC_TTS_WORKER_PATH variable overrides the lookup.
 */
export const resolveWorkerPath = (cwd: string = process.cwd()): string | undefined => {
  if (env.QVAC_TTS_WORKER_PATH) return path.resolve(env.QVAC_TTS_WORKER_PATH);
  let dir = cwd;
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = path.join(dir, WORKER_FILE);
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
};

type WorkerResult =
  | {
      ok: true;
      sampleRate: number;
      samples: number;
      durationMs: number;
      engine: string;
    }
  | { ok: false; error: string };

/**
 * Local text-to-speech with GGUF models through the QVAC SDK.
 *
 * The SDK runs in a short-lived Node.js child process (`scripts/qvac-tts-worker.mjs`):
 * it loads native addons that must stay out of the Next.js bundle, and each
 * job gets a fresh process so a model crash can never take the studio down.
 * No `bare` binary is needed — on Node.js the SDK starts its own runtime.
 */
export const createQvacTtsAudioGenerator = (): AudioGenerator => {
  const workerPath = resolveWorkerPath();
  const sdkInstalled = workerPath
    ? existsSync(path.join(path.dirname(path.dirname(workerPath)), 'node_modules', '@qvac', 'sdk'))
    : false;
  const model = env.QVAC_TTS_MODEL ?? DEFAULT_QVAC_MODEL;
  const engine = env.QVAC_TTS_ENGINE;

  const info: AudioGeneratorInfo = {
    provider: 'qvac',
    model,
    engine,
    language: env.QVAC_TTS_LANGUAGE,
    voice: env.QVAC_TTS_VOICE,
  };

  const missing = !workerPath
    ? `The speech worker script (${WORKER_FILE}) was not found. Set QVAC_TTS_WORKER_PATH.`
    : !sdkInstalled
      ? 'The local speech engine (@qvac/sdk) is not installed. Run `npm install` in the studio folder.'
      : undefined;

  return {
    name: 'qvac-local-tts',
    configured: missing === undefined,
    info,
    detail:
      missing ??
      `Local ${engine} model ${model === DEFAULT_QVAC_MODEL && !env.QVAC_TTS_MODEL ? `${model} (QVAC registry)` : path.basename(model)}`,

    async generate(request, signal) {
      if (missing || !workerPath) throw new Error(missing ?? 'The speech worker is missing.');
      const outputPath = path.join(
        await fs.mkdtemp(path.join(os.tmpdir(), 'studio-tts-')),
        'speech.wav',
      );
      const workDir = path.dirname(outputPath);
      const cleanup = () => fs.rm(workDir, { recursive: true, force: true });

      const worker = spawn(process.execPath, [workerPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
      });
      let timedOut = false;
      // Model downloads can be long; the worker gets a generous overall limit.
      const timeout = setTimeout(() => {
        timedOut = true;
        worker.kill('SIGKILL');
      }, env.QVAC_TTS_TIMEOUT_MS);

      let stdout = '';
      let stderr = '';
      worker.stdout.setEncoding('utf8');
      worker.stderr.setEncoding('utf8');
      worker.stdout.on('data', (chunk: string) => {
        stdout += chunk;
      });
      worker.stderr.on('data', (chunk: string) => {
        stderr = `${stderr}${chunk}`.slice(-8_000);
        for (const line of chunk.split('\n')) {
          if (line.trim()) logger.debug({ worker: 'qvac-tts' }, line.trim().slice(0, 500));
        }
      });

      const onAbort = () => worker.kill('SIGTERM');
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) worker.kill('SIGTERM');
      worker.stdin.end(
        JSON.stringify({
          ...request,
          modelSrc: request.model ?? model,
          engine: request.engine ?? engine,
          outputPath,
        }),
      );

      let exit: { code: number | null; signal: NodeJS.Signals | null };
      try {
        exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
          (resolve, reject) => {
            worker.on('error', reject);
            worker.on('close', (code, signalName) => resolve({ code, signal: signalName }));
          },
        );
      } catch (error) {
        worker.kill('SIGKILL');
        throw new Error(
          `Local speech generation could not start: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', onAbort);
      }

      if (signal.aborted) {
        await cleanup();
        throw abortError(signal);
      }

      const lastLine = stdout.trim().split('\n').pop() ?? '';
      let result: WorkerResult | undefined;
      try {
        result = JSON.parse(lastLine) as WorkerResult;
      } catch {
        result = undefined;
      }

      if (timedOut || exit.code !== 0 || !result || !result.ok) {
        await cleanup();
        const reason =
          result && !result.ok ? result.error : (stderr.trim().split('\n').pop() ?? '');
        throw new Error(
          timedOut
            ? `Local speech generation timed out after ${Math.round(env.QVAC_TTS_TIMEOUT_MS / 1000)}s.`
            : reason
              ? `Local speech generation failed: ${reason}`
              : `Local speech generation failed (worker exit ${exit.code ?? exit.signal}).`,
        );
      }

      try {
        const bytes = new Uint8Array(await fs.readFile(outputPath));
        return { bytes, mimeType: 'audio/wav', durationMs: result.durationMs };
      } finally {
        await cleanup();
      }
    },
  };
};

/**
 * The speech provider the studio uses: `AUDIO_TTS_PROVIDER` picks one
 * explicitly; "auto" prefers the OpenAI-compatible endpoint when it is fully
 * configured and falls back to the local GGUF engine (which needs no key).
 */
export const createAudioGenerator = (): AudioGenerator => {
  const openai = createTtsAudioGenerator();
  const qvac = createQvacTtsAudioGenerator();
  switch (env.AUDIO_TTS_PROVIDER) {
    case 'openai':
      return openai;
    case 'qvac':
      return qvac;
    default:
      return openai.configured ? openai : qvac;
  }
};

export const isTtsAudioConfigured = (): boolean => createAudioGenerator().configured;
