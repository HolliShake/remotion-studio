/**
 * MCP-only production of a NARRATED multi-scene video — the spec's
 * production workflow, against the real worker, TTS engine, renderers and
 * git storage:
 *
 *   get_project + tts_status → tts_speak per line (durations) → create_scene
 *   per scene (durations from the speech) → create_track_item +
 *   tts_attach per line → write_item_code per visual clip → wait_for_job →
 *   render_still + get_still → render_project → wait_for_job → get_render →
 *   download_render.
 *
 * Run with the worker already listening on the same database.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createDatabase } from '../src/server/db/db';
import { user } from '../src/server/db/schema';
import { createContainer } from '../src/server/container';
import { createStudioMcpServer } from '../src/modules/mcp/server/studio-mcp-server';
import { env } from '../src/env';

const ACTOR_ID = 'user-e2e-narrated';

const connect = async (container: ReturnType<typeof createContainer>) => {
  const server = createStudioMcpServer(container, { userId: ACTOR_ID });
  const client = new Client({ name: 'e2e-narrated', version: '1.0.0' });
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
  for (let round = 0; round < 90; round += 1) {
    const waited = (await json(client, 'wait_for_job', { jobId, timeoutSeconds: 10 })) as {
      done: boolean;
      job: { status: string; error?: string | null };
    };
    if (waited.done) return waited.job;
  }
  throw new Error(`job ${jobId} never finished`);
};

const sceneCode = (headline: string, accent: string): string => `import React from 'react';
import { AbsoluteFill, spring, useCurrentFrame, useVideoConfig } from 'remotion';

export const Item: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const entrance = spring({ frame, fps });
  const exit = Math.max(0, durationInFrames - frame - 10);
  return (
    <AbsoluteFill style={{ backgroundColor: '#101018', justifyContent: 'center', alignItems: 'center' }}>
      <h1 style={{
        color: '${accent}',
        fontSize: 110,
        fontFamily: 'sans-serif',
        letterSpacing: 4,
        transform: \`scale(\${entrance}) translateY(\${exit}px)\`,
      }}>${headline}</h1>
    </AbsoluteFill>
  );
};

export default Item;
`;

interface Line {
  text: string;
  headline: string;
  accent: string;
}

const LINES: Line[] = [
  {
    text: 'Every video starts as a blank timeline. Tonight, an external agent fills it in over MCP.',
    headline: 'BRIEF → TIMELINE',
    accent: '#7dd3fc',
  },
  {
    text: 'The agent writes the React code, the studio verifies it, and the render is ready to download.',
    headline: 'CODE → MP4',
    accent: '#f0abfc',
  },
];

const main = async (): Promise<void> => {
  const database = createDatabase(env.DATABASE_PATH);
  await database.db
    .insert(user)
    .values({
      id: ACTOR_ID,
      name: ACTOR_ID,
      email: 'e2e-narrated@example.com',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing();
  const container = createContainer(database.db);
  const client = await connect(container);

  // 1. Voices first: what can the speech provider do?
  const status = (await json(client, 'tts_status')) as {
    available: boolean;
    provider: string;
    model: string;
    presets: { id: string; available: boolean }[];
  };
  console.log(
    `tts_status: available=${status.available} provider=${status.provider} model=${status.model}`,
  );
  if (!status.available) throw new Error('TTS is not available; cannot narrate.');

  const { projectId } = (await json(client, 'create_project', {
    name: 'Narrated Teaser',
    prompt: 'A narrated two-scene teaser',
  })) as { projectId: string };
  const project = (await json(client, 'get_project', { projectId })) as {
    scenes: unknown[];
  };
  console.log('fresh project has', project.scenes.length, 'scenes');

  // 2. Speak every line first and record the durations.
  const spoken = [] as { assetId: string; durationSeconds: number }[];
  for (const line of LINES) {
    const speech = (await json(client, 'tts_speak', {
      projectId,
      text: line.text,
      voice: 'en-female',
    })) as { assetId: string; durationSeconds: number };
    console.log(`tts_speak: ${speech.assetId.slice(0, 8)} ${speech.durationSeconds.toFixed(2)}s`);
    spoken.push({ assetId: speech.assetId, durationSeconds: speech.durationSeconds });
  }

  // 3. Scene durations and line placement from the project's fps (30).
  const fps = 30;
  const verificationJobs: string[] = [];
  const itemIds: string[] = [];
  let renderSceneCount = 0;
  for (const [index, line] of LINES.entries()) {
    const speech = spoken[index]!;
    const narrationFrames = Math.ceil(speech.durationSeconds * fps) + 12; // tail padding
    const durationInFrames = Math.max(90, narrationFrames);
    const { sceneId } = (await json(client, 'create_scene', {
      projectId,
      title: `Scene ${index + 1}`,
      durationInFrames,
    })) as { sceneId: string };
    renderSceneCount += 1;

    // 4. The visual clip, authored by the client.
    const item = (await json(client, 'create_track_item', {
      sceneId,
      trackType: 'video',
      prompt: `Full-screen headline card "${line.headline}" on deep navy, springing in and settling.`,
      startFrame: 0,
      durationInFrames,
    })) as { itemId: string };
    itemIds.push(item.itemId);
    const written = (await json(client, 'write_item_code', {
      itemId: item.itemId,
      code: sceneCode(line.headline, line.accent),
      idempotencyKey: `narrated-scene-${index + 1}`,
    })) as { jobId: string };
    verificationJobs.push(written.jobId);

    // 5. The narration clip: attach the spoken audio after the last clip.
    const attached = (await json(client, 'tts_attach', {
      sceneId,
      assetId: speech.assetId,
      startFrame: 6,
    })) as { itemId: string; startFrame: number; durationInFrames: number };
    console.log(
      `scene ${index + 1}: ${durationInFrames}f, narration clip ${attached.durationInFrames}f @ ${attached.startFrame}f`,
    );
  }

  // 6. Wait for every verification job.
  for (const jobId of verificationJobs) {
    const job = await waitUntilDone(client, jobId);
    console.log(`verification ${jobId.slice(0, 8)}: ${job.status}`);
    if (job.status !== 'succeeded') {
      const log = (await json(client, 'get_job_log', { jobId })) as {
        events: { type: string; errors?: unknown }[];
      };
      throw new Error(
        `verification failed: ${job.error} | ${JSON.stringify(
          log.events.find((event) => event.type === 'typecheck'),
        )}`,
      );
    }
  }

  // 7. Look at one key frame per scene.
  const scenes = (await json(client, 'get_project', { projectId })) as {
    scenes: { id: string; durationInFrames: number }[];
  };
  for (const scene of scenes.scenes) {
    const still = (await json(client, 'render_still', {
      sceneId: scene.id,
      frame: Math.floor(scene.durationInFrames / 2),
    })) as { jobId: string };
    await waitUntilDone(client, still.jobId);
    const log = (await json(client, 'get_job_log', { jobId: still.jobId })) as {
      events: { type: string; stillId?: string }[];
    };
    const stillId = log.events.find((event) => event.type === 'render-done')?.stillId;
    const image = (await client.callTool({
      name: 'get_still',
      arguments: { stillId },
    })) as { content: { type: string; data?: string }[] };
    const bytes = Buffer.from(
      image.content.find((block) => block.type === 'image')?.data ?? '',
      'base64',
    );
    console.log(
      `still of ${scene.id.slice(0, 8)} (${bytes.byteLength} bytes):`,
      bytes.subarray(1, 4).toString('latin1') === 'PNG',
    );
  }

  // 8. The final MP4.
  const render = (await json(client, 'render_project', { projectId })) as { jobId: string };
  const renderJob = await waitUntilDone(client, render.jobId);
  console.log('render job:', renderJob.status, renderJob.error ?? '');
  if (renderJob.status !== 'succeeded') throw new Error('render failed');
  const meta = (await json(client, 'get_render', { jobId: render.jobId })) as {
    fileName: string;
    sizeBytes: number;
    durationSeconds: number;
  };
  console.log(
    `get_render: ${meta.fileName} ${meta.sizeBytes} bytes ${meta.durationSeconds.toFixed(2)}s (${renderSceneCount} scenes)`,
  );
  const download = (await client.callTool({
    name: 'download_render',
    arguments: { jobId: render.jobId },
  })) as { content: { type: string; text?: string; resource?: { blob?: string } }[] };
  const mp4 = Buffer.from(
    download.content.find((block) => block.type === 'resource')?.resource?.blob ?? '',
    'base64',
  );
  console.log(
    'download_render MP4:',
    mp4.byteLength === meta.sizeBytes && mp4.subarray(4, 8).toString('latin1') === 'ftyp',
    `(${mp4.byteLength} bytes)`,
  );
  console.log('Narrated multi-scene round-trip complete.');
  await client.close();
  database.sqlite.close();
};

void main().catch((error: unknown) => {
  console.error('E2E failed:', error);
  process.exitCode = 1;
});
