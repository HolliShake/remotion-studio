import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { job, jobEvent, project, user } from '@/server/db/schema';
import { createJobEventStore } from '@/server/jobs/events';
import { createJobQueue } from '@/server/jobs/queue';

let database: StudioDatabase | undefined;

afterEach(() => {
  database?.sqlite.close();
  database = undefined;
});

describe('project job event stream', () => {
  it('returns project events in global sequence order with job context', async () => {
    database = createDatabase(':memory:');
    const now = new Date();
    await database.db.insert(user).values({
      id: 'events-user',
      name: 'Events User',
      email: 'events@example.com',
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await database.db.insert(project).values({
      id: 'events-project',
      userId: 'events-user',
      name: 'Events Project',
      projectAbsPath: '/tmp/events-project',
      createdAt: now,
      updatedAt: now,
    });
    await database.db.insert(job).values([
      {
        id: 'events-job-a',
        projectId: 'events-project',
        kind: 'autopilot',
        status: 'running',
        payload: {},
      },
      {
        id: 'events-job-b',
        projectId: 'events-project',
        kind: 'agent',
        status: 'running',
        payload: { itemId: 'events-item', sceneId: 'events-scene' },
      },
    ]);
    await database.db.insert(jobEvent).values([
      { jobId: 'events-job-a', data: { type: 'status', status: 'queued' } },
      { jobId: 'events-job-b', data: { type: 'agent-tool', tool: 'write_file' } },
      { jobId: 'events-job-a', data: { type: 'autopilot-scene', sceneId: 'events-scene' } },
    ]);

    const events = createJobEventStore(database.db);
    const rows = await events.readProjectAfter('events-project', 1);
    expect(rows.map((row) => row.seq)).toEqual([2, 3]);
    expect(rows.map((row) => row.kind)).toEqual(['agent', 'autopilot']);
    expect(rows[0]?.payload).toEqual({ itemId: 'events-item', sceneId: 'events-scene' });
    expect(await events.readProjectAfter('another-project', 0)).toEqual([]);
  });

  it('cancels only active jobs scoped to deleted resources', async () => {
    database = createDatabase(':memory:');
    const now = new Date();
    await database.db.insert(user).values({
      id: 'cancel-user',
      name: 'Cancel User',
      email: 'cancel@example.com',
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await database.db.insert(project).values({
      id: 'cancel-project',
      userId: 'cancel-user',
      name: 'Cancel Project',
      projectAbsPath: '/tmp/cancel-project',
      createdAt: now,
      updatedAt: now,
    });
    await database.db.insert(job).values([
      {
        id: 'cancel-scene-job',
        projectId: 'cancel-project',
        kind: 'preview',
        status: 'running',
        payload: { sceneId: 'deleted-scene' },
      },
      {
        id: 'cancel-item-job',
        projectId: 'cancel-project',
        kind: 'agent',
        status: 'queued',
        payload: { itemId: 'deleted-item' },
      },
      {
        id: 'keep-job',
        projectId: 'cancel-project',
        kind: 'render',
        status: 'queued',
        payload: { sceneId: 'other-scene' },
      },
      {
        id: 'cancel-autopilot-job',
        projectId: 'cancel-project',
        kind: 'autopilot',
        status: 'running',
        payload: {},
      },
      {
        id: 'cancel-project-export',
        projectId: 'cancel-project',
        kind: 'render',
        status: 'queued',
        payload: { scope: 'project', projectId: 'cancel-project' },
      },
      {
        id: 'keep-finished-job',
        projectId: 'cancel-project',
        kind: 'agent',
        status: 'succeeded',
        payload: { itemId: 'deleted-item' },
      },
    ]);

    await createJobQueue(database.db).cancelForResources('cancel-project', {
      sceneIds: ['deleted-scene'],
      itemIds: ['deleted-item'],
      cancelProjectScoped: true,
    });

    const rows = await database.db.select({ id: job.id, status: job.status }).from(job);
    expect(rows).toEqual([
      { id: 'cancel-scene-job', status: 'cancelled' },
      { id: 'cancel-item-job', status: 'cancelled' },
      { id: 'keep-job', status: 'queued' },
      { id: 'cancel-autopilot-job', status: 'cancelled' },
      { id: 'cancel-project-export', status: 'cancelled' },
      { id: 'keep-finished-job', status: 'succeeded' },
    ]);
  });

  it('treats a deleted job row as cancelled', async () => {
    database = createDatabase(':memory:');
    expect(await createJobEventStore(database.db).isCancelled('deleted-job')).toBe(true);
  });
});
