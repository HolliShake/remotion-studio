import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { job, project, scene, track, trackItem, user } from '@/server/db/schema';
import { failGeneratingItem, releaseItemsOfFailedJob } from '@/server/jobs/failsafe';
import {
  isPoisonPill,
  recoverFailedJobsForUser,
  recoverJobs,
  requeueJob,
} from '@/server/jobs/recovery';
import { maxJobAttempts } from '@/server/jobs/attempts';
import { getLitequeQueue, resetLitequeQueueForTests } from '@/server/jobs/queue';
import { eq } from 'drizzle-orm';

let database: StudioDatabase | undefined;

const now = new Date();

const seed = async (): Promise<StudioDatabase> => {
  database = createDatabase(':memory:');
  const db = database.db;
  await db.insert(user).values({
    id: 'failsafe-user',
    name: 'Failsafe User',
    email: 'failsafe@example.com',
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(project).values({
    id: 'failsafe-project',
    userId: 'failsafe-user',
    name: 'Failsafe Project',
    projectAbsPath: '/tmp/failsafe-project',
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(scene).values({
    id: 'failsafe-scene',
    projectId: 'failsafe-project',
    title: 'Failsafe Scene',
    slug: 'failsafe-scene',
    position: 0,
    fps: 30,
    width: 1920,
    height: 1080,
    durationInFrames: 300,
  });
  await db.insert(track).values({
    id: 'failsafe-track',
    sceneId: 'failsafe-scene',
    type: 'video',
    title: 'Video 1',
    position: 0,
  });
  return database;
};

const insertItem = async (
  db: StudioDatabase['db'],
  id: string,
  status: 'generating' | 'ready' | 'failed' | 'draft',
): Promise<void> => {
  await db.insert(trackItem).values({
    id,
    trackId: 'failsafe-track',
    source: 'prompt',
    prompt: 'a clip',
    startFrame: 0,
    durationInFrames: 90,
    status,
  });
};

const statusOf = async (db: StudioDatabase['db'], itemId: string): Promise<string> => {
  const row = await db.select().from(trackItem).where(eq(trackItem.id, itemId)).get();
  return row?.status ?? 'missing';
};

afterEach(async () => {
  // The liteque queue database is shared by the whole file; clear pending
  // entries so absolute stats() counts stay meaningful per test.
  await getLitequeQueue()
    .cancelAllNonRunning()
    .catch(() => 0);
  database?.sqlite.close();
  database = undefined;
  resetLitequeQueueForTests();
});

describe('failsafe: a generating item never hangs', () => {
  it('failGeneratingItem moves a generating item to failed', async () => {
    const { db } = await seed();
    await insertItem(db, 'item-a', 'generating');
    expect(await failGeneratingItem(db, 'item-a')).toBe(true);
    expect(await statusOf(db, 'item-a')).toBe('failed');
  });

  it('leaves items that are not generating alone', async () => {
    const { db } = await seed();
    await insertItem(db, 'item-ready', 'ready');
    expect(await failGeneratingItem(db, 'item-ready')).toBe(false);
    expect(await statusOf(db, 'item-ready')).toBe('ready');
  });

  it('releaseItemsOfFailedJob releases the item of a crashed agent job', async () => {
    const { db } = await seed();
    await insertItem(db, 'item-b', 'generating');
    await db.insert(job).values({
      id: 'job-crashed',
      projectId: 'failsafe-project',
      kind: 'agent',
      status: 'failed',
      payload: { itemId: 'item-b' },
    });
    const events: { jobId: string; data: { type: string } & Record<string, unknown> }[] = [];
    await releaseItemsOfFailedJob(
      {
        db,
        appendEvent: async (jobId, data) => {
          events.push({ jobId, data });
        },
      },
      'job-crashed',
      'agent',
      { itemId: 'item-b' },
      'boom',
    );
    expect(await statusOf(db, 'item-b')).toBe('failed');
    expect(events).toHaveLength(1);
    expect(events[0]?.data.type).toBe('item-failed');
    expect(events[0]?.data.itemId).toBe('item-b');
  });

  it('ignores jobs without an item payload', async () => {
    const { db } = await seed();
    await db.insert(job).values({
      id: 'job-preview',
      projectId: 'failsafe-project',
      kind: 'preview',
      status: 'failed',
      payload: {},
    });
    await expect(
      releaseItemsOfFailedJob(
        { db, appendEvent: async () => undefined },
        'job-preview',
        'preview',
        {},
        'boom',
      ),
    ).resolves.toBeUndefined();
  });
});

describe('recovery: poison pill and continuation after a crash', () => {
  const depsFor = (db: StudioDatabase['db']) => ({
    db,
    appendEvent: (async () => undefined) as unknown as Parameters<
      typeof recoverJobs
    >[0]['appendEvent'],
    log: () => undefined,
  });

  it('resumes a crashed running job instead of failing it', async () => {
    const { db } = await seed();
    await insertItem(db, 'item-c', 'generating');
    await db.insert(job).values({
      id: 'job-running',
      projectId: 'failsafe-project',
      kind: 'agent',
      status: 'running',
      attempts: 1,
      payload: { itemId: 'item-c' },
    });

    const summary = await recoverJobs(depsFor(db));

    const jobRow = await db.select().from(job).where(eq(job.id, 'job-running')).get();
    expect(jobRow?.status).toBe('queued'); // it continues, not fails
    expect(await statusOf(db, 'item-c')).toBe('generating'); // still live
    expect(summary.resumed).toBe(1);
    const stats = await getLitequeQueue().stats();
    expect(stats.pending).toBe(1); // re-enqueued for the worker
  });

  it('quarantines a repeatedly crashing job as a poison pill', async () => {
    const { db } = await seed();
    await insertItem(db, 'item-poison', 'generating');
    await db.insert(job).values({
      id: 'job-crasher',
      projectId: 'failsafe-project',
      kind: 'agent',
      status: 'running',
      attempts: maxJobAttempts(), // crashed the worker too many times
      payload: { itemId: 'item-poison' },
    });

    const summary = await recoverJobs(depsFor(db));

    const jobRow = await db.select().from(job).where(eq(job.id, 'job-crasher')).get();
    expect(jobRow?.status).toBe('failed');
    expect(jobRow?.error).toContain('Poison pill');
    expect(await statusOf(db, 'item-poison')).toBe('failed'); // released
    expect(summary.crashQuarantined).toBe(1);
    const stats = await getLitequeQueue().stats();
    expect(stats.pending).toBe(0); // never re-enqueued
  });

  it('retries failed jobs within the attempt budget and skips poison pills', async () => {
    const { db } = await seed();
    await db.insert(job).values([
      {
        id: 'job-retry',
        projectId: 'failsafe-project',
        kind: 'preview',
        status: 'failed',
        attempts: 1,
        payload: {},
      },
      {
        id: 'job-spent',
        projectId: 'failsafe-project',
        kind: 'preview',
        status: 'failed',
        attempts: maxJobAttempts(),
        payload: {},
      },
    ]);

    const summary = await recoverJobs(depsFor(db));

    const retryRow = await db.select().from(job).where(eq(job.id, 'job-retry')).get();
    expect(retryRow?.status).toBe('queued');
    const spentRow = await db.select().from(job).where(eq(job.id, 'job-spent')).get();
    expect(spentRow?.status).toBe('failed');
    expect(summary.retried).toBe(1);
    expect(summary.skipped).toBe(1);
  });

  it('ensures every queued job has a queue entry, without duplicates', async () => {
    const { db } = await seed();
    await insertItem(db, 'item-queued', 'generating');
    await db.insert(job).values({
      id: 'job-queued',
      projectId: 'failsafe-project',
      kind: 'agent',
      status: 'queued',
      payload: { itemId: 'item-queued' },
    });

    const first = await recoverJobs(depsFor(db));
    const second = await recoverJobs(depsFor(db));

    expect(first.ensured).toBe(1);
    expect(second.ensured).toBe(0); // idempotency key deduped the entry
    const jobRow = await db.select().from(job).where(eq(job.id, 'job-queued')).get();
    expect(jobRow?.status).toBe('queued');
    expect(await statusOf(db, 'item-queued')).toBe('generating');
    const stats = await getLitequeQueue().stats();
    expect(stats.pending).toBe(1); // exactly one entry, not two
  });

  it('fails orphaned generating items that no job will ever update', async () => {
    const { db } = await seed();
    await insertItem(db, 'item-orphan', 'generating');

    const summary = await recoverJobs(depsFor(db));

    expect(await statusOf(db, 'item-orphan')).toBe('failed');
    expect(summary.releasedItems).toBe(1);
  });

  it('requeueJob refuses terminal jobs and quarantines at the cap', async () => {
    const { db } = await seed();
    await db.insert(job).values([
      {
        id: 'job-done',
        projectId: 'failsafe-project',
        kind: 'preview',
        status: 'succeeded',
        payload: {},
      },
      {
        id: 'job-capped',
        projectId: 'failsafe-project',
        kind: 'preview',
        status: 'failed',
        attempts: maxJobAttempts(),
        payload: {},
      },
    ]);
    const deps = depsFor(db);

    expect(
      await requeueJob(
        deps,
        { id: 'job-done', kind: 'preview', status: 'succeeded', payload: {}, attempts: 1 },
        'x',
      ),
    ).toBeNull();
    expect(isPoisonPill(maxJobAttempts())).toBe(true);
    expect(isPoisonPill(maxJobAttempts() - 1)).toBe(false);
    expect(
      await requeueJob(
        deps,
        {
          id: 'job-capped',
          kind: 'preview',
          status: 'failed',
          payload: {},
          attempts: maxJobAttempts(),
        },
        'boom',
      ),
    ).toBe('poison-pill');
  });

  it('recoverFailedJobsForUser only touches the actor\u2019s own projects', async () => {
    const { db } = await seed();
    await db.insert(job).values({
      id: 'job-mine',
      projectId: 'failsafe-project',
      kind: 'preview',
      status: 'failed',
      attempts: 1,
      payload: {},
    });
    const foreign = await createForeignProject(db);
    await db.insert(job).values({
      id: 'job-theirs',
      projectId: foreign,
      kind: 'preview',
      status: 'failed',
      attempts: 1,
      payload: {},
    });

    const results = await recoverFailedJobsForUser(depsFor(db), 'failsafe-user');

    expect(results).toHaveLength(1);
    expect(results[0]?.jobId).toBe('job-mine');
    const mine = await db.select().from(job).where(eq(job.id, 'job-mine')).get();
    expect(mine?.status).toBe('queued');
    const theirs = await db.select().from(job).where(eq(job.id, 'job-theirs')).get();
    expect(theirs?.status).toBe('failed');
  });
});

const createForeignProject = async (db: StudioDatabase['db']): Promise<string> => {
  const now2 = new Date();
  await db.insert(user).values({
    id: 'other-user',
    name: 'Other User',
    email: 'other@example.com',
    emailVerified: true,
    createdAt: now2,
    updatedAt: now2,
  });
  await db.insert(project).values({
    id: 'other-project',
    userId: 'other-user',
    name: 'Other Project',
    projectAbsPath: '/tmp/other-project',
    createdAt: now2,
    updatedAt: now2,
  });
  return 'other-project';
};

describe('recovery: obsolete failures are not replayed', () => {
  it('skips a failed job when a newer job exists for the same clip', async () => {
    const { db } = await seed();
    await insertItem(db, 'redone-item', 'ready');
    const base = {
      projectId: 'failsafe-project',
      kind: 'agent' as const,
      payload: { itemId: 'redone-item' },
      attempts: 1,
    };
    await db.insert(job).values([
      { ...base, id: 'old-job', status: 'failed', createdAt: new Date(1_000) },
      { ...base, id: 'new-job', status: 'succeeded', createdAt: new Date(2_000) },
    ]);
    const summary = await recoverJobs({ db, appendEvent: async () => {}, log: () => {} });
    expect(summary).toMatchObject({ retried: 0, skipped: 1 });
  });
});
