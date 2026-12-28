import { NotFoundError, DomainError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import { err, ok } from 'neverthrow';
import type { CommandResult } from '@/shared/result';
import type { JobQueue } from '@/server/jobs/queue';
import type { Db } from '@/server/db/db';
import { recoverFailedJobsForUser, type UserRecoveryResult } from '@/server/jobs/recovery';
import type { JobEventStore } from '@/server/jobs/events';
import type { SceneRepository } from '@/modules/scenes/application/ports';

import type { JobLookup } from './queries';

export type QueuePreviewCommand = { sceneId: string };

export const queuePreview =
  (deps: { scenes: SceneRepository; queue: JobQueue }) =>
  async (actor: Actor, cmd: QueuePreviewCommand): Promise<CommandResult<{ jobId: string }>> => {
    const scene = await deps.scenes.findByIdForUser(actor, cmd.sceneId);
    if (!scene) return err(new NotFoundError('scene'));
    const job = await deps.queue.enqueue({
      projectId: scene.projectId,
      kind: 'preview',
      payload: { sceneId: scene.id },
    });
    return ok(job);
  };

export type QueueRenderCommand = { sceneId: string };

export const queueRender =
  (deps: { scenes: SceneRepository; queue: JobQueue }) =>
  async (actor: Actor, cmd: QueueRenderCommand): Promise<CommandResult<{ jobId: string }>> => {
    const scene = await deps.scenes.findByIdForUser(actor, cmd.sceneId);
    if (!scene) return err(new NotFoundError('scene'));
    const job = await deps.queue.enqueue({
      projectId: scene.projectId,
      kind: 'render',
      payload: { scope: 'scene', sceneId: scene.id },
    });
    return ok(job);
  };

export type CancelJobCommand = { jobId: string };

export const cancelJob =
  (deps: { queue: JobQueue; jobs: JobLookup }) =>
  async (actor: Actor, cmd: CancelJobCommand): Promise<CommandResult<void>> => {
    try {
      // Job → project → owner; a foreign job looks identical to a missing one.
      const job = await deps.jobs.findByIdForUser(actor, cmd.jobId);
      if (!job) return err(new NotFoundError('job'));
      await deps.queue.cancel(cmd.jobId);
      return ok();
    } catch (error) {
      return err(error as DomainError);
    }
  };

/**
 * Continues every failed job of the actor's projects. Jobs already
 * quarantined as poison pills (attempt budget exhausted) are reported and
 * skipped — the worker keeps draining everything else.
 */
export const recoverFailedJobs =
  (deps: { db: Db; events: JobEventStore }) =>
  async (actor: Actor): Promise<CommandResult<{ jobs: UserRecoveryResult[] }>> => {
    try {
      const jobs = await recoverFailedJobsForUser(
        {
          db: deps.db,
          appendEvent: (jobId, data) => deps.events.append(jobId, data),
          log: () => undefined,
        },
        actor.userId,
      );
      return ok({ jobs });
    } catch (error) {
      return err(error as DomainError);
    }
  };
