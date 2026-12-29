import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { eq } from 'drizzle-orm';
import { job as jobTable, user } from '@/server/db/schema';
import { type StudioContainer } from '@/server/container';
import { createTestContainer } from '../helpers/remotion-skills';
import { createStudioMcpServer } from '@/modules/mcp/server/studio-mcp-server';
import { runAgentGenerationJob } from '@/modules/agent/application/orchestrator';
import { createSceneContextLoader } from '@/modules/agent/infrastructure/scene-context-loader';
import { createTypeChecker } from '@/modules/agent/infrastructure/type-checker';
import { createSuppliedCodeRuntime } from '@/modules/agent/infrastructure/supplied-code-runtime';
import { saveItemStateUnscoped } from '@/modules/timeline/infrastructure/track-item-repository';
import type { Actor } from '@/shared/types';
import { env } from '@/env';
import { isMcpAuthoredJob } from '@/server/jobs/authored';

/**
 * The production round-trip over MCP alone: project → scene → clip code →
 * verification job → timeline edits → assets → final cut → render job.
 */

let database: StudioDatabase;
let container: StudioContainer;

const alice: Actor = { userId: 'user-mcp-alice' };
const mallory: Actor = { userId: 'user-mcp-mallory' };

const connect = async (actor: Actor): Promise<Client> => {
  const server = createStudioMcpServer(container, actor);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
};

type Text = { type: string; text: string };
const json = async (
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> => {
  const result = await client.callTool({ name, arguments: args });
  const first = (result.content as Text[])[0];
  expect(first?.type).toBe('text');
  return JSON.parse(first!.text) as Record<string, unknown>;
};

const errorOf = async (
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<string> => {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).toBe(true);
  return (result.content as Text[])[0]?.text ?? '';
};

const GOOD_CODE = `import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';

export const Item: React.FC = () => {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 10], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  return (
    <AbsoluteFill style={{ backgroundColor: '#101018', opacity }}>
      <p style={{ color: 'white' }}>Authored over MCP</p>
    </AbsoluteFill>
  );
};

export default Item;
`;

const BROKEN_CODE = `import React from 'react';
export const Item: React.FC = () => {
  const missing: number = 'not a number';
  return <p>{missing}</p>;
};
`;

const FORBIDDEN_CODE = `import fs from 'node:fs';
import React from 'react';
export const Item: React.FC = () => <p>{fs ? 'x' : 'y'}</p>;
`;

/** Runs the orchestrator the way the worker does for an MCP-authored item. */
const runVerification = async (
  itemId: string,
  projectId: string,
  stillOk = true,
  sink?: { events: { type: string; errors?: unknown; error?: string }[] },
) => {
  const events = sink?.events ?? [];
  const job = await runAgentGenerationJob({
    contextLoader: createSceneContextLoader(database.db),
    workspace: container.workspace,
    typeChecker: createTypeChecker(),
    stillRenderer: {
      renderStill: async () => {
        if (!stillOk) throw new Error('The scene fails to render.');
        return '/tmp/still.png';
      },
    },
    timeline: container.timeline,
    saveItemState: (item) => saveItemStateUnscoped(database.db, item),
    createAgentRuntime: () => createSuppliedCodeRuntime(),
  })({
    jobId: `job-${itemId.slice(0, 8)}`,
    itemId,
    projectId,
    signal: new AbortController().signal,
    isCancelled: async () => false,
    emit: async (data) => {
      events.push(data);
    },
  });
  return { job, events };
};

beforeAll(async () => {
  database = createDatabase(env.DATABASE_PATH);
  container = createTestContainer(database.db);
  for (const actor of [alice, mallory]) {
    await database.db
      .insert(user)
      .values({
        id: actor.userId,
        name: actor.userId,
        email: `${actor.userId}@example.com`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
  }
});

afterAll(async () => {
  database.sqlite.close();
});

describe('MCP production round-trip', () => {
  let client: Client;
  let projectId = '';
  let sceneId = '';
  let itemId = '';
  let audioTrackId = '';
  let assetId = '';
  let failedItemId = '';

  beforeAll(async () => {
    client = await connect(alice);
  });

  it('exposes the full production tool surface', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name).sort();
    expect(names).toEqual(
      [
        'assemble_final_cut',
        'autopilot_project',
        'cancel_job',
        'create_project',
        'create_scene',
        'create_track_item',
        'delete_asset',
        'delete_item',
        'delete_project',
        'delete_scene',
        'download_render',
        'generate_item',
        'get_job',
        'get_project',
        'get_render',
        'get_scene',
        'get_still',
        'list_assets',
        'list_effects',
        'list_jobs',
        'list_projects',
        'list_scene_files',
        'read_memory',
        'read_scene_file',
        'recover_jobs',
        'render_project',
        'render_scene',
        'render_still',
        'update_item',
        'update_item_effects',
        'update_item_prompt',
        'update_item_settings',
        'update_project',
        'update_project_prompt',
        'update_scene',
        'update_track',
        'upload_asset',
        'wait_for_job',
        'write_item_code',
        'write_memory',
      ].sort(),
    );
  });

  it('creates a project, a scene and a prompt clip', async () => {
    projectId = (await json(client, 'create_project', { name: 'Teaser', prompt: 'A teaser' }))
      .projectId as string;
    const scene = await json(client, 'create_scene', {
      projectId,
      title: 'Cold Open',
      durationInFrames: 150,
      fps: 30,
      width: 1920,
      height: 1080,
    });
    sceneId = scene.sceneId as string;

    const item = await json(client, 'create_track_item', {
      sceneId,
      trackType: 'video',
      prompt:
        'Dark studio, the words AUTHORED OVER MCP fade up from black over the first ten frames on a deep navy backdrop.',
      startFrame: 0,
      durationInFrames: 150,
    });
    itemId = item.itemId as string;

    const sceneView = await json(client, 'get_scene', { sceneId });
    const tracks = (sceneView.timeline as { tracks: { id: string; type: string }[] }).tracks;
    audioTrackId = tracks.find((track) => track.type === 'audio')!.id;
    expect(sceneView.files as string[]).toContain('timeline.generated.tsx');
  });

  it('rejects bare-label briefs and keeps placement automatic', async () => {
    await expect(
      errorOf(client, 'create_track_item', { sceneId, trackType: 'video', prompt: 'Intro' }),
    ).resolves.toContain('bare label');
    const placed = await json(client, 'create_track_item', {
      sceneId,
      trackType: 'video',
      prompt: 'A second clip that follows the first one automatically on the video track.',
      durationInFrames: 30,
    });
    expect(placed.startFrame).toBe(150);
    await json(client, 'delete_item', { itemId: placed.itemId });
  });

  it('stores authored clip code without generating on request', async () => {
    const written = await json(client, 'write_item_code', {
      itemId,
      code: GOOD_CODE,
      extraFiles: [{ path: 'palette.ts', content: 'export const bg = "#101018";\n' }],
      generate: false,
    });
    expect(written.jobId).toBeUndefined();
    expect(written.files).toEqual(['index.tsx', 'palette.ts']);
    const file = await json(client, 'read_scene_file', {
      sceneId,
      path: `items/${itemId}/index.tsx`,
    });
    expect(file.content).toContain('Authored over MCP');
    // The compiler picked the component up even before verification.
    const timeline = await json(client, 'read_scene_file', {
      sceneId,
      path: 'timeline.generated.tsx',
    });
    expect(timeline.content).toContain(`./items/${itemId}`);
  });

  it('refuses files that escape the item folder or are not code', async () => {
    await expect(
      errorOf(client, 'write_item_code', {
        itemId,
        code: GOOD_CODE,
        extraFiles: [{ path: '../evil.tsx', content: 'export const x = 1;' }],
      }),
    ).resolves.toMatch(/escape|relative/i);
    await expect(
      errorOf(client, 'write_item_code', {
        itemId,
        code: GOOD_CODE,
        extraFiles: [{ path: 'notes.txt', content: 'nope' }],
      }),
    ).resolves.toMatch(/\.ts, \.tsx/);
  });

  it('queues a verification job for authored code and the item becomes ready', async () => {
    const written = await json(client, 'write_item_code', {
      itemId,
      code: GOOD_CODE,
      extraFiles: [{ path: 'palette.ts', content: 'export const bg = "#101018";\n' }],
    });
    const jobId = written.jobId as string;
    expect(jobId).toBeTruthy();
    const { job } = await json(client, 'get_job', { jobId });
    expect((job as { payload: Record<string, unknown> }).payload).toMatchObject({ author: 'mcp' });

    // The worker's part: the supplied-code runtime verifies, never writes.
    const { events } = await runVerification(itemId, projectId);
    expect(events.filter((event) => event.type === 'repair-attempt')).toHaveLength(1);
    const project = await json(client, 'get_project', { projectId });
    const scene = (
      project.scenes as {
        id: string;
        timeline: { tracks: { items: { id: string; status: string }[] }[] };
      }[]
    ).find((row) => row.id === sceneId);
    const status = scene!.timeline.tracks
      .flatMap((track) => track.items)
      .find((row) => row.id === itemId)?.status;
    expect(status).toBe('ready');
  });

  it('reports compiler errors and fails the item once, without repairing in place', async () => {
    const created = await json(client, 'create_track_item', {
      sceneId,
      trackType: 'video',
      prompt: 'A deliberately broken clip used to prove that compiler errors reach the MCP client.',
      startFrame: 150,
      durationInFrames: 30,
    });
    failedItemId = created.itemId as string;
    const written = await json(client, 'write_item_code', {
      itemId: failedItemId,
      code: BROKEN_CODE,
    });
    expect(written.jobId).toBeTruthy();
    try {
      const sink = { events: [] as { type: string; errors?: unknown }[] };
      await expect(runVerification(failedItemId, projectId, true, sink)).rejects.toThrow(
        /Generation failed after 1 attempt/,
      );
      // The compiler diagnostics are part of the job feed the client reads.
      const typecheck = sink.events.find((event) => event.type === 'typecheck');
      expect(typecheck).toBeDefined();
      expect(JSON.stringify(typecheck!.errors)).toContain('not assignable');
      // One pass only: the supplied-code runtime is never asked to repair.
      expect(sink.events.filter((event) => event.type === 'repair-attempt')).toHaveLength(1);
      expect((await container.queries.getTrackItem(alice, failedItemId)).status).toBe('failed');
    } finally {
      await json(client, 'delete_item', { itemId: failedItemId });
    }
  });

  it('rejects a forbidden import through the real typechecker', async () => {
    const created = await json(client, 'create_track_item', {
      sceneId,
      trackType: 'video',
      prompt:
        'A clip whose code smuggles a node import to prove the import allowlist still applies to MCP-authored code.',
      startFrame: 150,
      durationInFrames: 30,
    });
    const id = created.itemId as string;
    try {
      await json(client, 'write_item_code', { itemId: id, code: FORBIDDEN_CODE });
      const scene = await container.queries.getScene(alice, sceneId);
      const project = await container.queries.getProject(alice, projectId);
      const typecheck = await createTypeChecker().checkScene(project.projectAbsPath, scene.slug);
      expect(typecheck.ok).toBe(false);
      expect(typecheck.errors.some((error) => error.message.includes('node:fs'))).toBe(true);
    } finally {
      await json(client, 'delete_item', { itemId: id });
    }
  });

  it('fails cleanly when the still render rejects the clip', async () => {
    const created = await json(client, 'create_track_item', {
      sceneId,
      trackType: 'video',
      prompt:
        'A clip that compiles but cannot be rendered, to prove a still failure reaches the client.',
      startFrame: 150,
      durationInFrames: 30,
    });
    const id = created.itemId as string;
    try {
      await json(client, 'write_item_code', { itemId: id, code: GOOD_CODE });
      await expect(runVerification(id, projectId, false)).rejects.toThrow(/fails to render/);
      expect((await container.queries.getTrackItem(alice, id)).status).toBe('failed');
    } finally {
      await json(client, 'delete_item', { itemId: id });
    }
  });

  it('edits the timeline: move, resize, effects, settings, tracks, scene', async () => {
    await json(client, 'update_item', { itemId, startFrame: 15, durationInFrames: 120 });
    const effects = await json(client, 'list_effects');
    const firstEffect = (effects.itemEffects as { id: string }[])[0]!.id;
    await json(client, 'update_item_effects', { itemId, effects: [firstEffect] });
    await json(client, 'update_track', { trackId: audioTrackId, volume: 80, muted: false });
    await json(client, 'update_scene', { sceneId, durationInFrames: 240, title: 'Cold Open II' });

    const project = await json(client, 'get_project', { projectId });
    const scene = (
      project.scenes as {
        id: string;
        title: string;
        durationInFrames: number;
        timeline: {
          tracks: {
            type: string;
            volume: number;
            items: {
              id: string;
              startFrame: number;
              durationInFrames: number;
              effects: string[];
              status: string;
            }[];
          }[];
        };
      }[]
    ).find((row) => row.id === sceneId);
    expect(scene!.title).toBe('Cold Open II');
    expect(scene!.durationInFrames).toBe(240);
    const video = scene!.timeline.tracks.find((track) => track.type === 'video')!;
    const clip = video.items.find((row) => row.id === itemId)!;
    expect(clip.startFrame).toBe(15);
    expect(clip.durationInFrames).toBe(120);
    expect(clip.effects).toEqual([firstEffect]);
    // Changing the effects invalidated the verified code: the clip is stale.
    expect(clip.status).toBe('stale');
    const audio = scene!.timeline.tracks.find((track) => track.type === 'audio')!;
    expect(audio.volume).toBe(80);
  });

  it('uploads an asset and places it as an asset clip', async () => {
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]);
    const uploaded = await json(client, 'upload_asset', {
      projectId,
      data: `data:image/png;base64,${Buffer.from(png).toString('base64')}`,
    });
    assetId = uploaded.assetId as string;
    expect((uploaded.asset as { kind: string }).kind).toBe('image');
    const placed = await json(client, 'create_track_item', {
      sceneId,
      trackType: 'video',
      source: 'asset',
      assetId,
      startFrame: 150,
      durationInFrames: 60,
    });
    expect(placed.itemId).toBeTruthy();
    // The compiled timeline renders the image through staticFile.
    const timeline = await json(client, 'read_scene_file', {
      sceneId,
      path: 'timeline.generated.tsx',
    });
    expect(timeline.content).toContain('<Img');
    await expect(
      errorOf(client, 'create_track_item', {
        sceneId,
        trackType: 'audio',
        source: 'asset',
        assetId,
        durationInFrames: 30,
      }),
    ).resolves.toMatch(/audio/i);
  });

  it('assembles the Final Cut and queues a whole-project render', async () => {
    const second = await json(client, 'create_scene', {
      projectId,
      title: 'Title Card',
      durationInFrames: 90,
    });
    const finalCut = (await json(client, 'assemble_final_cut', { projectId })) as {
      sceneId: string;
      durationInFrames: number;
    };
    expect(finalCut.durationInFrames).toBe(240 + 90);

    // Re-assembling rebuilds the track instead of duplicating clips.
    const again = (await json(client, 'assemble_final_cut', { projectId })) as {
      sceneId: string;
      itemIds: string[];
    };
    expect(again.sceneId).toBe(finalCut.sceneId);
    expect(again.itemIds).toHaveLength(2);

    const { jobId } = (await json(client, 'render_project', { projectId })) as { jobId: string };
    const { job } = (await json(client, 'get_job', { jobId })) as {
      job: { kind: string; payload: Record<string, unknown> };
    };
    expect(job.kind).toBe('render');
    expect(job.payload).toMatchObject({ scope: 'project', projectId });

    const render = (await json(client, 'get_render', { jobId })) as { job: { status: string } };
    expect(render.job.status).toBe('queued');
    // Not finished yet: nothing to download.
    await expect(errorOf(client, 'download_render', { jobId })).resolves.toMatch(
      /no finished render/,
    );
    await json(client, 'cancel_job', { jobId });

    // The referenced scene is protected, the other one can go.
    await expect(
      errorOf(client, 'delete_scene', { sceneId: second.sceneId as string }),
    ).resolves.toMatch(/referenced/);
  });

  it('waits for jobs and times out on queued ones', async () => {
    const { jobId } = (await json(client, 'render_scene', { sceneId })) as { jobId: string };
    const waited = (await json(client, 'wait_for_job', { jobId, timeoutSeconds: 1 })) as {
      timedOut: boolean;
      job: { status: string };
    };
    expect(waited.timedOut).toBe(true);
    expect(waited.job.status).toBe('queued');
    await json(client, 'cancel_job', { jobId });
    const done = (await json(client, 'wait_for_job', { jobId, timeoutSeconds: 5 })) as {
      timedOut: boolean;
      job: { status: string };
    };
    expect(done.timedOut).toBe(false);
    expect(done.job.status).toBe('cancelled');
    const listed = (await json(client, 'list_jobs', { projectId })) as { jobs: { id: string }[] };
    expect(listed.jobs.some((job) => job.id === jobId)).toBe(true);
  });

  it('keeps every tool ownership-scoped for another user', async () => {
    const intruder = await connect(mallory);
    for (const [name, args] of [
      ['get_project', { projectId }],
      ['get_scene', { sceneId }],
      ['read_scene_file', { sceneId, path: 'Root.tsx' }],
      ['update_scene', { sceneId, title: 'Hacked' }],
      ['delete_scene', { sceneId }],
      [
        'create_track_item',
        {
          sceneId,
          trackType: 'video',
          prompt: 'A brief long enough to pass the label check for sure.',
        },
      ],
      ['write_item_code', { itemId, code: GOOD_CODE }],
      ['update_item', { itemId, startFrame: 0 }],
      ['delete_item', { itemId }],
      ['update_track', { trackId: audioTrackId, volume: 0 }],
      ['update_project', { projectId, name: 'Hacked' }],
      ['delete_project', { projectId }],
      ['read_memory', { projectId }],
      ['upload_asset', { projectId, data: Buffer.from('hello world!!').toString('base64') }],
      ['list_assets', { projectId }],
      ['render_scene', { sceneId }],
      ['render_project', { projectId }],
      ['assemble_final_cut', { projectId }],
      ['autopilot_project', { projectId }],
    ] as const) {
      const message = await errorOf(intruder, name, args as Record<string, unknown>);
      expect(message, name).toMatch(/not found|unknown|no .* track|asset/i);
    }
    // Listing a foreign project's jobs simply shows none of them.
    const foreignJobs = (await json(intruder, 'list_jobs', { projectId })) as { jobs: unknown[] };
    expect(foreignJobs.jobs).toEqual([]);
    // A foreign job id is indistinguishable from a missing one.
    const jobs = (await json(client, 'list_jobs', { projectId })) as { jobs: { id: string }[] };
    const foreignJob = jobs.jobs[0]!.id;
    await expect(errorOf(intruder, 'get_job', { jobId: foreignJob })).resolves.toMatch(
      /not found/i,
    );
    await expect(
      errorOf(intruder, 'wait_for_job', { jobId: foreignJob, timeoutSeconds: 1 }),
    ).resolves.toMatch(/not found/i);
    await expect(errorOf(intruder, 'download_render', { jobId: foreignJob })).resolves.toMatch(
      /not found/i,
    );
    // Nothing of Alice's was changed by the attempts above.
    const project = await json(client, 'get_project', { projectId });
    expect(project.name).toBe('Teaser');
    expect((project.scenes as unknown[]).length).toBe(3);
  });

  it('marks authored jobs so the worker fails them once instead of requeueing', () => {
    expect(isMcpAuthoredJob({ kind: 'agent', payload: { itemId: 'x', author: 'mcp' } })).toBe(true);
    expect(isMcpAuthoredJob({ kind: 'agent', payload: { itemId: 'x' } })).toBe(false);
    expect(isMcpAuthoredJob({ kind: 'agent', payload: { itemId: 'x', author: 'model' } })).toBe(
      false,
    );
    expect(isMcpAuthoredJob({ kind: 'render', payload: { scope: 'project', author: 'mcp' } })).toBe(
      false,
    );
    expect(isMcpAuthoredJob({ kind: 'agent', payload: {} })).toBe(false);
  });

  it('deletes an empty project over MCP when asked', async () => {
    const temp = (await json(client, 'create_project', { name: 'Disposable' })).projectId as string;
    await json(client, 'delete_project', { projectId: temp });
    await expect(errorOf(client, 'get_project', { projectId: temp })).resolves.toMatch(
      /not found/i,
    );
  });

  it('deletes a fully produced project: jobs, assets, asset clips, Final Cut references', async () => {
    // The teaser project has every restrict-protected reference by now:
    // scene-reference clips in the Final Cut, an image asset clip, job rows.
    await json(client, 'delete_project', { projectId });
    await expect(errorOf(client, 'get_project', { projectId })).resolves.toMatch(/not found/i);
    const rows = await database.db.select().from(user).where(eq(user.id, alice.userId)).all();
    expect(rows).toHaveLength(1);
    const jobs = await database.db.select().from(jobTable).all();
    expect(jobs.filter((row) => row.projectId === projectId)).toHaveLength(0);
  });
});
