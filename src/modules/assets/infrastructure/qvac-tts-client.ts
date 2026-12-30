import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import path from 'node:path';
import { logger } from '@/server/logger';

export interface QvacTtsOptions {
  modelDir: string;
  referenceAudio?: string;
  language: string;
  useGpu: boolean;
}

interface HelperResult {
  type: 'result';
  id: string;
  sampleRate?: number;
  samples?: number;
  error?: string;
}

interface PendingResult {
  resolve: (value: { sampleRate: number; samples: number }) => void;
  reject: (error: Error) => void;
  signal: AbortSignal;
  onAbort: () => void;
}

const require = createRequire(import.meta.url);
const helperPath = fileURLToPath(
  new URL('../../../../scripts/qvac-tts-worker.cjs', import.meta.url),
);
const bareBinary = path.join(path.dirname(require.resolve('bare')), 'bin', 'bare');

const abortError = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new Error('Audio generation was cancelled.');

export class QvacTtsClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private outputDir: string | null = null;
  private startupPromise: Promise<void> | null = null;
  private ready = false;
  private stderrTail = '';
  private readonly pending = new Map<string, PendingResult>();
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: QvacTtsOptions) {}

  synthesize(
    text: string,
    signal: AbortSignal,
  ): Promise<{ bytes: Uint8Array; durationMs: number }> {
    const result = this.queue.then(() => this.synthesizeOne(text, signal));
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async synthesizeOne(
    text: string,
    signal: AbortSignal,
  ): Promise<{ bytes: Uint8Array; durationMs: number }> {
    if (signal.aborted) throw abortError(signal);
    await this.ensureStarted();
    if (signal.aborted) throw abortError(signal);
    const outputDir = this.outputDir;
    if (!outputDir) throw new Error('The local TTS helper has no output directory.');

    const id = randomUUID();
    const result = await new Promise<{ sampleRate: number; samples: number }>((resolve, reject) => {
      if (signal.aborted) {
        reject(abortError(signal));
        return;
      }
      const child = this.child;
      if (!child || !this.ready) {
        reject(new Error('The local TTS helper is not running.'));
        return;
      }

      const onAbort = (): void => {
        try {
          child.stdin.write(`${JSON.stringify({ type: 'cancel', id })}\n`);
        } catch {
          reject(abortError(signal));
        }
      };
      this.pending.set(id, { resolve, reject, signal, onAbort });
      signal.addEventListener('abort', onAbort, { once: true });

      try {
        child.stdin.write(`${JSON.stringify({ type: 'synthesize', id, text })}\n`);
      } catch (error) {
        this.pending.delete(id);
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });

    const outputPath = path.join(outputDir, `${id}.wav`);
    try {
      const bytes = new Uint8Array(await readFile(outputPath));
      return {
        bytes,
        durationMs: Math.round((result.samples / result.sampleRate) * 1000),
      };
    } finally {
      try {
        await unlink(outputPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          logger.warn({ error, outputPath }, 'could not remove temporary TTS WAV');
        }
      }
    }
  }

  private async ensureStarted(): Promise<void> {
    if (this.child && this.ready) return;
    if (!this.startupPromise) {
      this.startupPromise = this.start().catch((error: unknown) => {
        this.startupPromise = null;
        throw error;
      });
    }
    await this.startupPromise;
  }

  private async start(): Promise<void> {
    const helperOutputDir = await mkdtemp(path.join(tmpdir(), 'qvac-tts-'));
    this.outputDir = helperOutputDir;

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      QVAC_TTS_MODEL_DIR: path.resolve(this.options.modelDir),
      QVAC_TTS_OUTPUT_DIR: helperOutputDir,
      QVAC_TTS_LANGUAGE: this.options.language,
      QVAC_TTS_USE_GPU: String(this.options.useGpu),
    };
    if (this.options.referenceAudio) {
      env.QVAC_TTS_REFERENCE_AUDIO = path.resolve(this.options.referenceAudio);
    } else {
      delete env.QVAC_TTS_REFERENCE_AUDIO;
    }

    const child = spawn(process.execPath, [bareBinary, helperPath], {
      cwd: process.cwd(),
      env,
      stdio: 'pipe',
    });
    this.child = child;
    this.stderrTail = '';

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(startupTimeout);
        if (error) reject(error);
        else resolve();
      };
      const startupTimeout = setTimeout(() => {
        child.stdin.end();
        finish(new Error('Timed out loading the local Chatterbox TTS model.'));
      }, 5 * 60_000);
      startupTimeout.unref();

      const lines = createInterface({ input: child.stdout });
      lines.on('line', (line) => {
        let message: {
          type?: string;
          id?: string;
          error?: string;
          sampleRate?: number;
          samples?: number;
        };
        try {
          message = JSON.parse(line) as typeof message;
        } catch (error) {
          logger.warn({ error, line }, 'invalid response from local TTS helper');
          return;
        }

        if (message.type === 'ready') {
          this.ready = true;
          finish();
          return;
        }
        if (message.type === 'startup-error') {
          finish(new Error(message.error || 'The local Chatterbox TTS helper failed to start.'));
          return;
        }
        if (message.type === 'result' && message.id) {
          this.resolveResult(message as HelperResult);
          return;
        }
        if (message.type === 'error') {
          logger.warn({ error: message.error }, 'local TTS helper reported a protocol error');
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        this.stderrTail = `${this.stderrTail}${chunk.toString()}`.slice(-4000);
      });
      child.stdin.on('error', (error) => this.handleExit(child, error));
      child.once('error', (error) => {
        finish(error);
        this.handleExit(child, error);
      });
      child.once('exit', (code, signal) => {
        const detail = this.stderrTail ? `: ${this.stderrTail.trim()}` : '';
        finish(
          new Error(
            `The local Chatterbox TTS helper exited before it was ready (code ${code ?? signal})${detail}`,
          ),
        );
        this.handleExit(child, new Error('The local Chatterbox TTS helper exited.'));
      });
    });
  }

  private resolveResult(message: HelperResult): void {
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    pending.signal.removeEventListener('abort', pending.onAbort);

    if (pending.signal.aborted) {
      pending.reject(abortError(pending.signal));
    } else if (message.error) {
      pending.reject(new Error(message.error));
    } else if (!message.sampleRate || !message.samples) {
      pending.reject(new Error('The local TTS helper returned an invalid audio result.'));
    } else {
      pending.resolve({ sampleRate: message.sampleRate, samples: message.samples });
    }
  }

  private handleExit(child: ChildProcessWithoutNullStreams, error: Error): void {
    if (this.child !== child) return;
    this.child = null;
    this.ready = false;
    this.startupPromise = null;
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      pending.signal.removeEventListener('abort', pending.onAbort);
      pending.reject(error);
    }
    const outputDir = this.outputDir;
    this.outputDir = null;
    if (outputDir) {
      void rm(outputDir, { recursive: true, force: true }).catch((cleanupError: unknown) =>
        logger.warn({ error: cleanupError, outputDir }, 'could not remove temporary TTS directory'),
      );
    }
  }

  async stop(): Promise<void> {
    let child = this.child;
    if (!child) {
      await this.queue;
      child = this.child;
    }
    if (!child) return;

    for (const [id, pending] of this.pending) {
      try {
        child.stdin.write(`${JSON.stringify({ type: 'cancel', id })}\n`);
      } catch (error) {
        logger.warn({ error }, 'could not cancel local TTS synthesis during shutdown');
      }
      this.pending.delete(id);
      pending.signal.removeEventListener('abort', pending.onAbort);
      pending.reject(new Error('The local TTS helper is shutting down.'));
    }
    await Promise.race([this.queue, new Promise<void>((resolve) => setTimeout(resolve, 5000))]);

    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once('close', () => resolve());
    });
    child.stdin.end();
    await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 5000))]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 1000))]);
    }
    if (this.child === child) this.handleExit(child, new Error('The local TTS helper stopped.'));
  }
}

let sharedClient: QvacTtsClient | undefined;
let stopPromise: Promise<void> | undefined;

export const synthesizeWithQvac = (
  options: QvacTtsOptions,
  text: string,
  signal: AbortSignal,
): Promise<{ bytes: Uint8Array; durationMs: number }> => {
  sharedClient ??= new QvacTtsClient(options);
  return sharedClient.synthesize(text, signal);
};

export const stopQvacTtsHelper = async (): Promise<void> => {
  if (stopPromise) return stopPromise;
  const client = sharedClient;
  sharedClient = undefined;
  stopPromise = client?.stop() ?? Promise.resolve();
  try {
    await stopPromise;
  } finally {
    stopPromise = undefined;
  }
};
