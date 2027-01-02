/**
 * MCP-only production round-trip against the real worker, renderers and git
 * storage (the acceptance walk-through of the spec):
 *
 *   create_project → create_scene → create_track_item → write_item_code →
 *   wait_for_job (typecheck + still + compile + commit) → get_job_log →
 *   render_still → get_still → render_project → wait_for_job → get_render →
 *   download_render (inline MP4 + signed URL)
 *
 * Run with the worker already listening on the same database:
 *   DATABASE_PATH=/tmp/e2e/data.db WORKSPACE_ROOT=/tmp/e2e/workspace \
 *     npx tsx scripts/e2e-mcp-roundtrip.ts
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createDatabase } from '../src/server/db/db';
import { user } from '../src/server/db/schema';
import { createContainer } from '../src/server/container';
import { createStudioMcpServer } from '../src/modules/mcp/server/studio-mcp-server';
import { env } from '../src/env';

const ACTOR_ID = 'user-e2e-mcp';

const connect = async (container: ReturnType<typeof createContainer>) => {
  const server = createStudioMcpServer(container, { userId: ACTOR_ID });
  const client = new Client({ name: 'e2e-driver', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
};

const json = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { type: string; text?: string }[];
  };
  const first = result.content.find((block) => block.type === 'text');
  if (result.isError) throw new Error(`${name} failed: ${first?.text}`);
  return JSON.parse(first?.text ?? '{}') as Record<string, unknown>;
};

const waitUntilDone = async (client: Client, jobId: string) => {
  for (let round = 0; round < 120; round += 1) {
    const waited = (await json(client, 'wait_for_job', { jobId, timeoutSeconds: 10 })) as {
      done: boolean;
      job: { status: string; error?: string | null };
    };
    if (waited.done) return waited.job;
  }
  throw new Error(`job ${jobId} never finished`);
};

const CODE = `import React from 'react';
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';

export const Item: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const entrance = spring({ frame, fps });
  const opacity = interpolate(frame, [durationInFrames - 10, durationInFrames], [1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  return (
    <AbsoluteFill style={{ backgroundColor: '#101018', justifyContent: 'center', alignItems: 'center' }}>
      <h1 style={{ color: '#7dd3fc', fontSize: 120, transform: \`scale(\${entrance})\`, opacity }}>
        AUTHORED OVER MCP
      </h1>
    </AbsoluteFill>
  );
};

export default Item;
`;

const main = async (): Promise<void> => {
  const database = createDatabase(env.DATABASE_PATH);
  await database.db
    .insert(user)
    .values({
      id: ACTOR_ID,
      name: ACTOR_ID,
      email: 'e2e-mcp@example.com',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing();
  const container = createContainer(database.db);
  const client = await connect(container);

  // generate_item must refuse video items without a model provider.
  const { projectId } = (await json(client, 'create_project', {
    name: 'E2E Teaser',
    prompt: 'A teaser',
  })) as { projectId: string };
  const { sceneId } = (await json(client, 'create_scene', {
    projectId,
    title: 'Cold Open',
    durationInFrames: 60,
  })) as { sceneId: string };
  const { itemId } = (await json(client, 'create_track_item', {
    sceneId,
    trackType: 'video',
    prompt: 'Deep navy backdrop, the words AUTHORED OVER MCP spring in and fade out at the end.',
    startFrame: 0,
    durationInFrames: 60,
  })) as { itemId: string };
  const refused = (await client.callTool({
    name: 'generate_item',
    arguments: { itemId },
  })) as { isError?: boolean; content: { type: string; text?: string }[] };
  console.log(
    'generate_item refused without a model provider:',
    refused.isError === true && /write_item_code/.test(refused.content[0]?.text ?? ''),
  );

  // Author the clip and queue verification.
  const written = (await json(client, 'write_item_code', {
    itemId,
    code: CODE,
    idempotencyKey: 'e2e-1',
  })) as { files: string[]; jobId: string };
  console.log('write_item_code files:', written.files.join(', '), 'job:', written.jobId);
  const again = (await json(client, 'write_item_code', {
    itemId,
    code: CODE,
    idempotencyKey: 'e2e-1',
  })) as { jobId: string; idempotent: boolean };
  console.log('idempotent retry returns the same job:', again.jobId === written.jobId);

  const job = await waitUntilDone(client, written.jobId);
  console.log('verification job status:', job.status, job.error ?? '');
  if (job.status !== 'succeeded') throw new Error('verification did not succeed');
  const log = (await json(client, 'get_job_log', { jobId: written.jobId, limit: 10 })) as {
    events: { type: string; errors?: unknown }[];
  };
  console.log('job log tail:', log.events.map((event) => event.type).join(', '));

  // The stored code matches the submission exactly.
  const stored = (await json(client, 'read_scene_file', {
    sceneId,
    path: `items/${itemId}/index.tsx`,
  })) as { content: string };
  console.log('stored code matches the submission exactly:', stored.content === CODE);

  // A still frame, returned as an image block.
  const still = (await json(client, 'render_still', { sceneId, frame: 30 })) as {
    jobId: string;
  };
  await waitUntilDone(client, still.jobId);
  const stillLog = (await json(client, 'get_job_log', { jobId: still.jobId })) as {
    events: { type: string; stillId?: string }[];
  };
  const stillId = stillLog.events.find((event) => event.type === 'render-done')?.stillId;
  const stillResult = (await client.callTool({
    name: 'get_still',
    arguments: { stillId },
  })) as { content: { type: string; data?: string; mimeType?: string }[] };
  const image = stillResult.content.find((block) => block.type === 'image');
  const imageBytes = Buffer.from(image?.data ?? '', 'base64');
  console.log(
    'get_still returned a PNG image:',
    image?.mimeType === 'image/png' && imageBytes.subarray(1, 4).toString('latin1') === 'PNG',
    `(${imageBytes.byteLength} bytes)`,
  );

  // The final MP4.
  const render = (await json(client, 'render_project', { projectId })) as { jobId: string };
  const renderJob = await waitUntilDone(client, render.jobId);
  console.log('render job status:', renderJob.status, renderJob.error ?? '');
  if (renderJob.status !== 'succeeded') throw new Error('render did not succeed');
  const meta = (await json(client, 'get_render', { jobId: render.jobId })) as {
    status: string;
    fileName: string;
    sizeBytes: number;
    durationSeconds: number;
  };
  console.log(
    'get_render:',
    meta.status,
    meta.fileName,
    `${meta.sizeBytes} bytes`,
    `${meta.durationSeconds}s`,
  );
  const download = (await client.callTool({
    name: 'download_render',
    arguments: { jobId: render.jobId },
  })) as { content: { type: string; text?: string; resource?: { blob?: string } }[] };
  const downloadMeta = JSON.parse(
    download.content.find((block) => block.type === 'text')?.text ?? '{}',
  ) as { url: string; sizeBytes: number };
  const mp4 = Buffer.from(
    download.content.find((block) => block.type === 'resource')?.resource?.blob ?? '',
    'base64',
  );
  console.log(
    'download_render inline MP4:',
    mp4.byteLength === downloadMeta.sizeBytes && mp4.subarray(4, 8).toString('latin1') === 'ftyp',
    `(${mp4.byteLength} bytes)`,
  );
  const urlResponse = await fetch(downloadMeta.url);
  console.log(
    'signed URL serves the MP4 without server access:',
    urlResponse.ok && (await urlResponse.arrayBuffer()).byteLength === downloadMeta.sizeBytes,
  );

  console.log('E2E round-trip complete.');
  await client.close();
  database.sqlite.close();
};

void main().catch((error: unknown) => {
  console.error('E2E failed:', error);
  process.exitCode = 1;
});
