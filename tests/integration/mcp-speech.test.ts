import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { user } from '@/server/db/schema';
import { createContainer, type StudioContainer } from '@/server/container';
import { createStudioMcpServer } from '@/modules/mcp/server/studio-mcp-server';
import type { Actor } from '@/shared/types';
import { env } from '@/env';
import type { AudioGenerator, GeneratedAudio } from '@/modules/assets/application/ports';
import { sineWav } from '../helpers/wav';

let database: StudioDatabase;
let studio: StudioContainer;
const actor: Actor = { userId: 'user-mcp-speech' };

const fakeGenerator = (): AudioGenerator => ({
  name: 'fake-tts',
  configured: true,
  detail: 'fake provider for tests',
  info: { provider: 'qvac', model: 'fake' },
  async generate(request): Promise<GeneratedAudio> {
    const seconds = Math.max(1, Math.round(request.text.length / 10));
    return { bytes: sineWav(seconds), mimeType: 'audio/wav', durationMs: seconds * 1000 };
  },
});

const readText = (result: {
  content: { type: string; text?: string }[];
}): Record<string, unknown> =>
  JSON.parse(result.content.find((c) => c.type === 'text')?.text ?? '{}') as Record<
    string,
    unknown
  >;

beforeAll(async () => {
  database = createDatabase(env.DATABASE_PATH);
  studio = createContainer(database.db, { audioGenerator: fakeGenerator() });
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
});

afterAll(async () => {
  database.sqlite.close();
});

describe('MCP speech tools', () => {
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  let projectId = '';
  let sceneId = '';

  beforeAll(async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createStudioMcpServer(studio, actor);
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    const project = await studio.commands.createProject(actor, { name: 'MCP Narration' });
    if (project.isOk()) projectId = project.value.id;
    const scene = await studio.commands.createScene(actor, { projectId, title: 'MCP Scene' });
    if (scene.isOk()) sceneId = scene.value.id;
  });

  it('registers the speech tools', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    for (const name of [
      'tts_status',
      'tts_speak',
      'tts_attach',
      'tts_speak_in_scene',
      'get_asset_audio',
    ]) {
      expect(names).toContain(name);
    }
    const speak = tools.find((tool) => tool.name === 'tts_speak_in_scene');
    expect(Object.keys(speak?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(['sceneId', 'text', 'trackId', 'startFrame', 'voice', 'speed']),
    );
    expect(speak?.inputSchema.required).toEqual(expect.arrayContaining(['sceneId', 'text']));
  });

  it('tts_status reports the provider', async () => {
    const result = await client.callTool({ name: 'tts_status', arguments: {} });
    expect(result.isError).toBeFalsy();
    const status = readText(result as never);
    expect(status).toMatchObject({ available: true, provider: 'qvac' });
    expect(
      (status.presets as { id: string; available: boolean }[]).map((p) => [p.id, p.available]),
    ).toEqual([
      ['en-female', true],
      ['en-male', true],
      ['fil-female', false],
      ['fil-male', false],
    ]);
  });

  it('tts_speak creates an asset and tts_attach places it on the scene', async () => {
    const speak = await client.callTool({
      name: 'tts_speak',
      arguments: { projectId, text: 'Narration for the scene.' }, // 24 chars → 2 s
    });
    expect(speak.isError).toBeFalsy();
    const spoken = readText(speak as never);
    expect(spoken).toMatchObject({ durationMs: 2000, mimeType: 'audio/wav' });
    expect(spoken.contentUrl).toMatch(`/api/assets/${spoken.assetId}/content`);

    const attach = await client.callTool({
      name: 'tts_attach',
      arguments: { sceneId, assetId: spoken.assetId },
    });
    expect(attach.isError).toBeFalsy();
    const attached = readText(attach as never);
    expect(attached).toMatchObject({ attached: true, startFrame: 0, assetId: spoken.assetId });
    expect(attached.itemId).toBeTruthy();
  });

  it('tts_speak_in_scene returns an inline audio block with returnAudio-like data', async () => {
    const result = await client.callTool({
      name: 'tts_speak_in_scene',
      arguments: { sceneId, text: 'Second clip.' }, // 12 chars → 1 s
    });
    expect(result.isError).toBeFalsy();
    expect(readText(result as never)).toMatchObject({
      attached: true,
      startFrame: (2000 / 1000) * 30,
      durationInFrames: 30,
      durationMs: 1000,
    });
  });

  it('tts_speak with returnAudio adds an MCP audio content block', async () => {
    const result = (await client.callTool({
      name: 'tts_speak',
      arguments: { projectId, text: 'Inline audio please.', returnAudio: true },
    })) as { content: { type: string; data?: string; mimeType?: string; text?: string }[] };
    const audio = result.content.find((block) => block.type === 'audio');
    expect(audio?.mimeType).toBe('audio/wav');
    expect(
      Buffer.from(audio?.data ?? '', 'base64')
        .subarray(0, 4)
        .toString('latin1'),
    ).toBe('RIFF');
  });

  it('get_asset_audio returns the recording of an audio asset', async () => {
    const assetId = readText(
      (await client.callTool({
        name: 'tts_speak',
        arguments: { projectId, text: 'Fetch me.' },
      })) as never,
    ).assetId as string;
    const result = (await client.callTool({
      name: 'get_asset_audio',
      arguments: { assetId },
    })) as { content: { type: string; data?: string; text?: string }[] };
    expect(result.content.find((block) => block.type === 'audio')?.data).toBeTruthy();
    expect(readText(result as never)).toMatchObject({ assetId, mimeType: 'audio/wav' });
  });

  it('speaks with a preset id as the voice', async () => {
    const result = await client.callTool({
      name: 'tts_speak',
      arguments: { projectId, text: 'Preset through MCP.', voice: 'en-female' },
    });
    expect(result.isError).toBeFalsy();
    const refused = await client.callTool({
      name: 'tts_speak',
      arguments: { projectId, text: 'Kumusta.', voice: 'fil-male' },
    });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toMatch(/No local GGUF speech engine speaks Filipino/);
  });

  it('reports domain errors as tool errors, not crashes', async () => {
    const result = await client.callTool({
      name: 'tts_attach',
      arguments: { sceneId, assetId: '00000000-0000-0000-0000-000000000000' },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/not found/);
  });
});
