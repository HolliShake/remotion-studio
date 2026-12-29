import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { env } from '@/env';

/**
 * Durable per-job progress, so a job that is resumed after a crash, a timeout
 * or a retry does not pay for work it already did (model calls, TTS, planning).
 * One small JSON file per job beside the database: no migration, and nothing
 * lands in the user's project repository or activity feed.
 *
 * Checkpoints are an optimization only — every read or write failure degrades
 * to "no checkpoint" and the job simply does the work again.
 */
export interface CheckpointStore {
  load<T>(jobId: string): Promise<T | null>;
  save(jobId: string, data: unknown): Promise<void>;
  clear(jobId: string): Promise<void>;
}

export const createFileCheckpointStore = (
  directory: string = path.join(path.dirname(env.DATABASE_PATH), 'checkpoints'),
): CheckpointStore => {
  const fileOf = (jobId: string): string => {
    if (!/^[A-Za-z0-9-]+$/.test(jobId)) throw new Error('Invalid job id.');
    return path.join(directory, `${jobId}.json`);
  };
  return {
    async load<T>(jobId: string): Promise<T | null> {
      try {
        return JSON.parse(await fs.readFile(fileOf(jobId), 'utf8')) as T;
      } catch {
        return null;
      }
    },
    async save(jobId, data) {
      try {
        await fs.mkdir(directory, { recursive: true });
        const target = fileOf(jobId);
        // Write-then-rename: a crash never leaves a half-written checkpoint.
        await fs.writeFile(`${target}.tmp`, JSON.stringify(data));
        await fs.rename(`${target}.tmp`, target);
      } catch {
        // Best effort.
      }
    },
    async clear(jobId) {
      try {
        await fs.rm(fileOf(jobId), { force: true });
      } catch {
        // Best effort.
      }
    },
  };
};

export const fingerprint = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
