import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { user } from '@/server/db/schema';
import { createTestContainer } from '../helpers/remotion-skills';
import { createStudioMcpServer } from '@/modules/mcp/server/studio-mcp-server';
import type { StudioContainer } from '@/server/container';

/** Real bridge process → HTTP → real MCP server and database. */
let database: StudioDatabase;
let container: StudioContainer;
let server: http.Server;
let url = '';
const actors = { owner: { userId: 'mcp-owner' }, other: { userId: 'mcp-other' } };

beforeAll(async () => {
  database = createDatabase(':memory:');
  container = createTestContainer(database.db);
  for (const { userId } of Object.values(actors)) {
    await database.db.insert(user).values({
      id: userId,
      name: userId,
      email: `${userId}@example.com`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const actor = req.headers.authorization === 'Bearer owner' ? actors.owner : actors.other;
    const mcp = createStudioMcpServer(container, actor);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    await mcp.connect(transport);
    const response = await transport.handleRequest(
      new Request(`http://localhost${req.url}`, {
        method: 'POST',
        headers: req.headers as Record<string, string>,
        body: Buffer.concat(chunks),
      }),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(await response.text());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(() => {
  server.close();
  database.sqlite.close();
});

interface Reply {
  id: number;
  result: {
    isError?: boolean;
    content: { text: string }[];
    tools: { name: string }[];
  };
}

/** Sends requests through one bridge process and returns replies by id. */
const bridge = (token: string, requests: { method: string; params: object }[]) =>
  new Promise<Reply[]>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(process.cwd(), 'bin/remotionstudio-mcp.mjs')],
      { env: { ...process.env, REMOTIONSTUDIO_URL: url, REMOTIONSTUDIO_MCP_TOKEN: token } },
    );
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    child.on('error', reject);
    child.on('close', () =>
      resolve(
        output
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as Reply)
          .sort((a, b) => a.id - b.id),
      ),
    );
    child.stdin.end(
      requests.map((r, i) => JSON.stringify({ jsonrpc: '2.0', id: i, ...r })).join('\n'),
    );
  });

const call = async (token: string, name: string, args: object = {}) => {
  const [reply] = await bridge(token, [
    { method: 'tools/call', params: { name, arguments: args } },
  ]);
  const { isError, content } = reply!.result;
  const text = content[0]!.text;
  return { isError: Boolean(isError), text, data: isError ? null : JSON.parse(text) };
};

describe('MCP tools over the stdio bridge', () => {
  it('lists the new tools', async () => {
    const [reply] = await bridge('owner', [{ method: 'tools/list', params: {} }]);
    const names = reply!.result.tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['studio_status', 'render_project']));
    expect(new Set(names).size).toBe(names.length);
  });

  it('drives a project, guards deletes and isolates other users', async () => {
    const { projectId } = (await call('owner', 'create_project', { name: 'MCP' })).data;
    const { sceneId } = (await call('owner', 'create_scene', { projectId, title: 'One' })).data;
    const { itemId } = (
      await call('owner', 'create_track_item', {
        sceneId,
        trackType: 'video',
        prompt: 'A bold neon title card reading HELLO that springs in and fades out',
      })
    ).data;

    const status = (await call('owner', 'studio_status')).data;
    expect(status.projects[0]).toMatchObject({ projectId, clips: { draft: 1 } });
    expect(
      (await call('owner', 'list_effects', { kind: 'item' })).data.effects.length,
    ).toBeGreaterThan(0);
    const readiness = (await call('owner', 'check_render_readiness', { projectId })).data;
    expect(readiness.ready).toBe(false);
    const dryRun = await call('owner', 'generate_pending_items', { projectId, dryRun: true });
    expect(dryRun.data.itemIds).toEqual([itemId]);
    const moved = await call('owner', 'set_item_timing', { itemId, startFrame: 30 });
    expect(moved.isError).toBe(false);
    expect((await call('owner', 'delete_item', { itemId })).isError).toBe(true);

    for (const [name, args] of [
      ['check_render_readiness', { projectId }],
      ['list_renders', { projectId }],
      ['render_project', { projectId }],
      ['list_scene_files', { sceneId }],
      ['delete_item', { itemId, confirm: true }],
    ] as const) {
      expect((await call('other', name, args)).isError, name).toBe(true);
    }

    const { jobId } = (await call('owner', 'render_scene', { sceneId })).data;
    expect((await call('other', 'get_job_log', { jobId })).isError).toBe(true);
    expect((await call('owner', 'cancel_job', { jobId })).isError).toBe(false);
    const waited = (await call('owner', 'wait_for_job', { jobId })).data;
    expect(waited).toMatchObject({ done: true, job: { status: 'cancelled' } });
    expect((await call('owner', 'delete_item', { itemId, confirm: true })).isError).toBe(false);
  }, 90_000);

  it('creates voice-over audio through the configured TTS provider', async () => {
    const mcp = createStudioMcpServer(container, actors.owner, {
      available: true,
      provider: 'test-local-tts',
    });
    const client = new Client({ name: 'audio-test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverTransport);
    await client.connect(clientTransport);

    const status = await client.callTool({ name: 'audio_status', arguments: {} });
    expect(JSON.parse((status.content as { text: string }[])[0]!.text)).toMatchObject({
      available: true,
      provider: 'test-local-tts',
      type: 'text-to-speech',
    });

    const project = await container.commands.createProject(actors.owner, { name: 'Audio MCP' });
    expect(project.isOk()).toBe(true);
    if (project.isErr()) return;
    const scene = await container.commands.createScene(actors.owner, {
      projectId: project.value.id,
      title: 'Narration',
    });
    expect(scene.isOk()).toBe(true);
    if (scene.isErr()) return;

    const generated = await client.callTool({
      name: 'generate_audio',
      arguments: { sceneId: scene.value.id, prompt: 'The future starts now.' },
    });
    expect(generated.isError).toBeFalsy();
    const { jobId } = JSON.parse((generated.content as { text: string }[])[0]!.text) as {
      jobId: string;
    };
    expect((await container.queries.getJob(actors.owner, jobId)).kind).toBe('audio');
    await client.close();
  });

  it('reports unavailable TTS and refuses audio generation', async () => {
    const mcp = createStudioMcpServer(container, actors.owner, {
      available: false,
      provider: 'test-local-tts',
    });
    const client = new Client({ name: 'audio-unavailable-test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverTransport);
    await client.connect(clientTransport);

    const status = await client.callTool({ name: 'audio_status', arguments: {} });
    expect(JSON.parse((status.content as { text: string }[])[0]!.text)).toMatchObject({
      available: false,
      provider: 'test-local-tts',
    });
    const generated = await client.callTool({
      name: 'generate_audio',
      arguments: { sceneId: 'missing-scene', prompt: 'The future starts now.' },
    });
    expect(generated.isError).toBe(true);
    expect((generated.content as { text: string }[])[0]!.text).toContain(
      'Text-to-speech is unavailable',
    );
    await client.close();
  });
});
