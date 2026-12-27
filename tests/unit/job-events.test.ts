import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { job, jobEvent, project, user } from '@/server/db/schema';
import { createJobEventStore } from '@/server/jobs/events';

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
});
