import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { eq } from 'drizzle-orm';
import fs from 'node:fs/promises';
import path from 'node:path';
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
 * verification job → timeline edits → assets → render retrieval.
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
  expect(result.isError ?? false, `the ${name} tool errored: ${first?.text ?? ''}`).toBe(false);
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
export default Item;
`;

const FORBIDDEN_CODE = `import fs from 'node:fs';
import React from 'react';
export const Item: React.FC = () => <p>{fs ? 'x' : 'y'}</p>;
export default Item;
`;

const PALETTE = 'export const bg = "#101018";\n';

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

const statusOf = async (client: Client, projectId: string, sceneId: string, itemId: string) => {
  const project = await json(client, 'get_project', { projectId });
  const scene = (
    project.scenes as {
      id: string;
      timeline: { tracks: { items: { id: string; status: string }[] }[] };
    }[]
  ).find((row) => row.id === sceneId);
  return scene!.timeline.tracks.flatMap((track) => track.items).find((row) => row.id === itemId)
    ?.status;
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

  beforeAll(async () => {
    client = await connect(alice);
  });

  it('exposes the full production tool surface', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name).sort();
    expect(names).toEqual(
      [
        // studio-mcp-server.ts: projects, memory, scenes, items, generation, speech
        'autopilot_project',
        'create_project',
        'create_scene',
        'create_track_item',
        'generate_item',
        'get_asset_audio',
        'get_job',
        'get_project',
        'list_assets',
        'list_jobs',
        'list_projects',
        'read_memory',
        'tts_attach',
        'tts_speak',
        'tts_speak_in_scene',
        'tts_status',
        'update_item_prompt',
        'update_project_prompt',
        'write_memory',
        // studio-mcp-tools.ts: helpers, jobs, rendering, editing, assets, code
        'build_preview',
        'cancel_job',
        'check_render_readiness',
        'delete_item',
        'delete_scene',
        'download_render',
        'generate_pending_items',
        'get_job_log',
        'get_render',
        'get_still',
        'list_effects',
        'list_renders',
        'list_scene_files',
        'place_asset',
        'read_scene_file',
        'render_project',
        'render_scene',
        'render_still',
        'retry_failed_jobs',
        'set_item_audio',
        'set_item_effects',
        'set_item_timing',
        'studio_status',
        'update_scene',
        'update_track',
        'upload_asset',
        'wait_for_job',
        'write_item_code',
      ].sort(),
    );
    expect(new Set(names).size).toBe(names.length);
  });

  it('creates a project, a scene and a prompt clip', async () => {
    projectId = (await json(client, 'create_project', { name: 'Teaser', prompt: 'A teaser' }))
      .projectId as string;
    const scene = await json(client, 'create_scene', {
      projectId,
      title: 'Cold Open',
      durationInFrames: 150,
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

    const files = await json(client, 'list_scene_files', { sceneId });
    expect(files.files as string[]).toContain('timeline.generated.tsx');
    const project = await json(client, 'get_project', { projectId });
    const created = (
      project.scenes as {
        id: string;
        timeline: { tracks: { id: string; type: string }[] };
      }[]
    ).find((row) => row.id === sceneId)!;
    audioTrackId = created.timeline.tracks.find((track) => track.type === 'audio')!.id;
  });

  it('stores authored clip code without generating on request', async () => {
    const written = await json(client, 'write_item_code', {
      itemId,
      code: GOOD_CODE,
      extraFiles: [{ path: 'palette.ts', content: PALETTE }],
      generate: false,
    });
    expect(written.jobId).toBeUndefined();
    expect(written.files).toEqual(['index.tsx', 'palette.ts']);
    const file = await json(client, 'read_scene_file', {
      sceneId,
      path: `items/${itemId}/index.tsx`,
    });
    // Stored code matches the submitted code exactly.
    expect(file.content).toBe(GOOD_CODE);
    const palette = await json(client, 'read_scene_file', {
      sceneId,
      path: `items/${itemId}/palette.ts`,
    });
    expect(palette.content).toBe(PALETTE);
    // The compiled timeline imports the component even before verification.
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
    await expect(
      errorOf(client, 'write_item_code', {
        itemId,
        code: GOOD_CODE,
        extraFiles: [{ path: '/abs/path.tsx', content: 'export const x = 1;' }],
      }),
    ).resolves.toMatch(/escape|relative/i);
  });

  it('queues a verification job for authored code and the item becomes ready', async () => {
    const written = await json(client, 'write_item_code', {
      itemId,
      code: GOOD_CODE,
      extraFiles: [{ path: 'palette.ts', content: PALETTE }],
    });
    const jobId = written.jobId as string;
    expect(jobId).toBeTruthy();
    const job = await json(client, 'get_job', { jobId });
    expect((job as { payload: Record<string, unknown> }).payload).toMatchObject({ author: 'mcp' });

    // The worker's part: the supplied-code runtime verifies, never writes.
    const { events } = await runVerification(itemId, projectId);
    expect(events.filter((event) => event.type === 'repair-attempt')).toHaveLength(1);
    expect(await statusOf(client, projectId, sceneId, itemId)).toBe('ready');
  });

  it('reports compiler errors with file and line, keeps the files, accepts a fix', async () => {
    const created = await json(client, 'create_track_item', {
      sceneId,
      trackType: 'video',
      prompt: 'A deliberately broken clip used to prove that compiler errors reach the MCP client.',
      startFrame: 150,
      durationInFrames: 30,
    });
    const failedItemId = created.itemId as string;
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
      // One pass only: the supplied-code runtime is never asked to repair.
      expect(sink.events.filter((event) => event.type === 'repair-attempt')).toHaveLength(1);
      // The compiler diagnostics are part of the job feed the client reads.
      const typecheck = sink.events.find((event) => event.type === 'typecheck');
      expect(typecheck).toBeDefined();
      const errors = typecheck!.errors as { file: string; line: number; message: string }[];
      expect(errors.length).toBeGreaterThan(0);
      expect(errors[0]!.file).toContain(`items/${failedItemId}/index.tsx`);
      expect(errors[0]!.line).toBeGreaterThan(0);
      expect(errors.map((e) => e.message).join('\n')).toContain('not assignable');
      expect(await statusOf(client, projectId, sceneId, failedItemId)).toBe('failed');
      // The submitted files are kept for correction, not rolled back.
      const kept = await json(client, 'read_scene_file', {
        sceneId,
        path: `items/${failedItemId}/index.tsx`,
      });
      expect(kept.content).toBe(BROKEN_CODE);

      // A corrected resubmission succeeds.
      await json(client, 'write_item_code', { itemId: failedItemId, code: GOOD_CODE });
      await runVerification(failedItemId, projectId);
      expect(await statusOf(client, projectId, sceneId, failedItemId)).toBe('ready');
    } finally {
      await json(client, 'delete_item', { itemId: failedItemId, confirm: true });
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
      await json(client, 'write_item_code', { itemId: id, code: FORBIDDEN_CODE, generate: false });
      const scene = await container.queries.getScene(alice, sceneId);
      const project = await container.queries.getProject(alice, projectId);
      const typecheck = await createTypeChecker().checkScene(project.projectAbsPath, scene.slug);
      expect(typecheck.ok).toBe(false);
      expect(typecheck.errors.some((error) => error.message.includes('node:fs'))).toBe(true);
    } finally {
      await json(client, 'delete_item', { itemId: id, confirm: true });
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
      expect(await statusOf(client, projectId, sceneId, id)).toBe('failed');
    } finally {
      await json(client, 'delete_item', { itemId: id, confirm: true });
    }
  });

  it('retries with the same idempotencyKey without duplicating the job', async () => {
    const created = await json(client, 'create_track_item', {
      sceneId,
      trackType: 'video',
      prompt: 'A clip that proves idempotent retries never queue a second verification job.',
      startFrame: 150,
      durationInFrames: 30,
    });
    const id = created.itemId as string;
    try {
      const first = await json(client, 'write_item_code', {
        itemId: id,
        code: GOOD_CODE,
        idempotencyKey: 'retry-once',
      });
      const second = await json(client, 'write_item_code', {
        itemId: id,
        code: GOOD_CODE,
        idempotencyKey: 'retry-once',
      });
      expect(second.jobId).toBe(first.jobId);
      expect(second.idempotent).toBe(true);
      const jobs = (await json(client, 'list_jobs', { projectId, limit: 100 })) as {
        jobs: { payload: Record<string, unknown> }[];
      };
      const withKey = jobs.jobs.filter(
        (row) => (row.payload ?? {}).idempotencyKey === 'retry-once',
      );
      expect(withKey).toHaveLength(1);
    } finally {
      await json(client, 'delete_item', { itemId: id, confirm: true });
    }
  });

  it('keeps generate_item off video clips without a model provider', async () => {
    // The test environment runs the local template runtime (no model).
    expect(env.AGENT_RUNTIME).toBe('local');
    const message = await errorOf(client, 'generate_item', { itemId });
    expect(message).toMatch(/write_item_code/);
    // Audio-track prompt items (speech) still queue their audio job.
    const narration = await json(client, 'create_track_item', {
      sceneId,
      trackType: 'audio',
      prompt: 'Welcome to the teaser.',
      durationInFrames: 60,
    });
    const queued = await json(client, 'generate_item', { itemId: narration.itemId });
    expect(queued.jobId).toBeTruthy();
    await json(client, 'cancel_job', { jobId: queued.jobId as string });
    await json(client, 'delete_item', { itemId: narration.itemId, confirm: true });
  });

  it('edits the timeline: move, resize, effects, settings, tracks, scene', async () => {
    await json(client, 'set_item_timing', { itemId, startFrame: 15, durationInFrames: 120 });
    const effects = await json(client, 'list_effects');
    const firstEffect = (effects.effects as { id: string }[])[0]!.id;
    await json(client, 'set_item_effects', { itemId, effects: [firstEffect] });
    await json(client, 'update_track', { trackId: audioTrackId, volume: 80, muted: false });
    const updated = await json(client, 'update_scene', {
      sceneId,
      durationInFrames: 240,
      title: 'Cold Open II',
    });
    expect((updated.scene as { title: string }).title).toBe('Cold Open II');
    expect((updated.scene as { durationInFrames: number }).durationInFrames).toBe(240);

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
      base64: Buffer.from(png).toString('base64'),
    });
    const assetId = uploaded.assetId as string;
    const assets = (await json(client, 'list_assets', { projectId })) as {
      assets: { id: string; kind: string }[];
    };
    expect(assets.assets.find((asset) => asset.id === assetId)?.kind).toBe('image');

    // Place it on the video track as an asset clip.
    const project = await json(client, 'get_project', { projectId });
    const scene = (
      project.scenes as {
        id: string;
        timeline: { tracks: { id: string; type: string }[] };
      }[]
    ).find((row) => row.id === sceneId)!;
    const videoTrackId = scene.timeline.tracks.find((track) => track.type === 'video')!.id;
    const placed = await json(client, 'place_asset', {
      trackId: videoTrackId,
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
  });

  it('renders stills and returns them as image blocks', async () => {
    const { jobId } = (await json(client, 'render_still', { sceneId, frame: 12 })) as {
      jobId: string;
    };
    const job = (await json(client, 'get_job', { jobId })) as {
      kind: string;
      payload: Record<string, unknown>;
    };
    expect(job.kind).toBe('still');
    expect(job.payload).toMatchObject({ sceneId, frame: 12 });
    await json(client, 'cancel_job', { jobId });

    // get_still returns an image content block for a still asset.
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]);
    const uploaded = await json(client, 'upload_asset', {
      projectId,
      base64: Buffer.from(png).toString('base64'),
    });
    const still = (await client.callTool({
      name: 'get_still',
      arguments: { stillId: uploaded.assetId },
    })) as { content: { type: string; data?: string; mimeType?: string; text?: string }[] };
    const image = still.content.find((block) => block.type === 'image');
    expect(image?.mimeType).toBe('image/png');
    expect(
      Buffer.from(image?.data ?? '', 'base64')
        .subarray(0, 4)
        .toString('latin1'),
    ).toBe(`${String.fromCharCode(0x89)}PNG`);
  });

  it('queues a whole-project render and reports its retrieval', async () => {
    // A second scene: the export plays both in order.
    const second = await json(client, 'create_scene', {
      projectId,
      title: 'Title Card',
      durationInFrames: 90,
    });
    expect(second.sceneId).toBeTruthy();

    const { jobId } = (await json(client, 'render_project', { projectId })) as { jobId: string };
    const job = (await json(client, 'get_job', { jobId })) as {
      kind: string;
      payload: Record<string, unknown>;
    };
    expect(job.kind).toBe('render');
    expect(job.payload).toMatchObject({ scope: 'project', projectId, preset: 'desktop' });

    const render = (await json(client, 'get_render', { jobId })) as { status: string };
    expect(render.status).toBe('queued');
    // Not finished yet: nothing to download.
    await expect(errorOf(client, 'download_render', { jobId })).resolves.toMatch(
      /no finished render/,
    );
    await json(client, 'cancel_job', { jobId });
  });

  it('returns render metadata and the MP4 itself for a finished render', async () => {
    const project = await container.queries.getProject(alice, projectId);
    const rendersDir = path.join(project.projectAbsPath, 'renders');
    await fs.mkdir(rendersDir, { recursive: true });
    const bytes = Buffer.from('fake-mp4-bytes-for-the-round-trip');
    const fileName = `export-${Date.now()}.mp4`;
    await fs.writeFile(path.join(rendersDir, fileName), bytes);

    // A succeeded render job whose event log points at the file.
    const renderJobId = crypto.randomUUID();
    await database.db.insert(jobTable).values({
      id: renderJobId,
      projectId,
      kind: 'render',
      payload: { scope: 'project', projectId },
      status: 'succeeded',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await container.events.append(renderJobId, {
      type: 'render-done',
      output: path.join(rendersDir, fileName),
      fileName,
    });

    const render = (await json(client, 'get_render', { jobId: renderJobId })) as {
      status: string;
      fileName: string;
      sizeBytes: number;
      durationSeconds: number;
    };
    expect(render.status).toBe('succeeded');
    expect(render.fileName).toBe(fileName);
    expect(render.sizeBytes).toBe(bytes.byteLength);
    // Two scenes at 30 fps: 240 + 90 frames.
    expect(render.durationSeconds).toBeCloseTo((240 + 90) / 30, 5);

    const download = (await client.callTool({
      name: 'download_render',
      arguments: { jobId: renderJobId },
    })) as {
      content: { type: string; text?: string; resource?: { blob?: string; mimeType?: string } }[];
    };
    const meta = JSON.parse(download.content.find((block) => block.type === 'text')!.text!) as {
      fileName: string;
      sizeBytes: number;
      url: string;
      expiresAt: string;
    };
    expect(meta.fileName).toBe(fileName);
    expect(meta.sizeBytes).toBe(bytes.byteLength);
    expect(meta.url).toMatch(new RegExp(`/p/${projectId}/renders/${fileName}`));
    expect(meta.url).toContain('t=');
    expect(new Date(meta.expiresAt).getTime()).toBeGreaterThan(Date.now());
    const resource = download.content.find((block) => block.type === 'resource')!;
    expect(resource.resource?.mimeType).toBe('video/mp4');
    expect(Buffer.from(resource.resource?.blob ?? '', 'base64').equals(bytes)).toBe(true);
  });

  it('waits for jobs and times out on queued ones', async () => {
    const { jobId } = (await json(client, 'render_scene', { sceneId })) as { jobId: string };
    const waited = (await json(client, 'wait_for_job', { jobId, timeoutSeconds: 1 })) as {
      done: boolean;
      timedOut: boolean;
      job: { status: string };
      events: unknown[];
    };
    expect(waited.timedOut).toBe(true);
    expect(waited.done).toBe(false);
    expect(waited.job.status).toBe('queued');
    await json(client, 'cancel_job', { jobId });
    const done = (await json(client, 'wait_for_job', { jobId, timeoutSeconds: 5 })) as {
      done: boolean;
      timedOut: boolean;
      job: { status: string };
    };
    expect(done.done).toBe(true);
    expect(done.timedOut).toBe(false);
    expect(done.job.status).toBe('cancelled');
    const listed = (await json(client, 'list_jobs', { projectId })) as { jobs: { id: string }[] };
    expect(listed.jobs.some((job) => job.id === jobId)).toBe(true);
  });

  it('keeps every tool ownership-scoped for another user', async () => {
    const intruder = await connect(mallory);
    for (const [name, args] of [
      ['get_project', { projectId }],
      ['read_scene_file', { sceneId, path: 'Root.tsx' }],
      ['update_scene', { sceneId, title: 'Hacked' }],
      ['delete_scene', { sceneId, confirm: true }],
      [
        'create_track_item',
        {
          sceneId,
          trackType: 'video',
          prompt: 'A brief long enough to pass the label check for sure.',
        },
      ],
      ['write_item_code', { itemId, code: GOOD_CODE }],
      ['set_item_timing', { itemId, startFrame: 0 }],
      ['delete_item', { itemId, confirm: true }],
      ['update_track', { trackId: audioTrackId, volume: 0 }],
      ['read_memory', { projectId }],
      ['upload_asset', { projectId, base64: Buffer.from('hello world!!').toString('base64') }],
      ['list_assets', { projectId }],
      ['render_scene', { sceneId }],
      ['render_project', { projectId }],
      ['render_still', { sceneId, frame: 0 }],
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
    await expect(errorOf(intruder, 'get_render', { jobId: foreignJob })).resolves.toMatch(
      /not found/i,
    );
    await expect(errorOf(intruder, 'download_render', { jobId: foreignJob })).resolves.toMatch(
      /not found/i,
    );
    await expect(
      errorOf(intruder, 'write_item_code', { itemId, code: GOOD_CODE, generate: false }),
    ).resolves.toMatch(/not found/i);
    // Nothing of Alice's was changed by the attempts above.
    const project = await json(client, 'get_project', { projectId });
    expect(project.name).toBe('Teaser');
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

  it('cleans up: the teaser project and its rows', async () => {
    await container.commands.deleteProject(alice, { projectId });
    await expect(errorOf(client, 'get_project', { projectId })).resolves.toMatch(/not found/i);
    const jobs = await database.db.select().from(jobTable).all();
    expect(jobs.filter((row) => row.projectId === projectId)).toHaveLength(0);
    const rows = await database.db.select().from(user).where(eq(user.id, alice.userId)).all();
    expect(rows).toHaveLength(1);
  });
});
