import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { account, user } from '@/server/db/schema';
import { type StudioContainer } from '@/server/container';
import { createTestContainer } from '../helpers/remotion-skills';
import { createProjectRepository } from '@/modules/projects/infrastructure/project-repository';
import { createSceneRepository } from '@/modules/scenes/infrastructure/scene-repository';
import { createTrackRepository } from '@/modules/timeline/infrastructure/track-repository';
import { createTrackItemRepository } from '@/modules/timeline/infrastructure/track-item-repository';
import { getAiSettings } from '@/modules/ai-settings/application/queries';
import { saveProviderConfig } from '@/modules/ai-settings/application/commands';
import { encryptToken, decryptToken } from '@/modules/copilot/infrastructure/copilot-token-cipher';
import { createAgentRuntimeFactory } from '@/modules/agent/infrastructure/runtime-factory';
import { generateMcpToken } from '@/modules/ai-settings/infrastructure/ai-settings-repositories';
import { parsePlan, runProjectAutopilot } from '@/modules/autopilot/application/autopilot';
import { createStudioMcpServer } from '@/modules/mcp/server/studio-mcp-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Actor } from '@/shared/types';
import type { AgentRuntime } from '@/modules/agent/application/ports';
import type { CopilotTokenInspector } from '@/modules/copilot/application/ports';

let database: StudioDatabase;
let container: StudioContainer;
const actor: Actor = { userId: 'user-ai-policy' };

const fakeInspector = (login = 'octocat'): CopilotTokenInspector => ({
  inspect: async () => ({ login, models: [] }),
});

beforeAll(async () => {
  database = createDatabase(process.env.DATABASE_PATH!);
  container = createTestContainer(database.db);
  await database.db
    .insert(user)
    .values({
      id: actor.userId,
      name: 'AI Policy User',
      email: 'ai-policy@example.com',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing();
});

afterAll(async () => {
  database.sqlite.close();
});

/** A runtime whose only job is to answer with a fixed plan. */
const planRuntime = (plan: unknown): AgentRuntime => ({
  name: 'fake',
  async *run(task) {
    expect(task.responseMode).toBe('complete');
    yield { type: 'status', message: JSON.stringify(plan) };
  },
});

describe('login-method policy', () => {
  it('connects Copilot automatically for a GitHub-login user', async () => {
    // The OAuth token Better Auth stored in the account row.
    await database.db
      .insert(account)
      .values({
        id: 'acc-1',
        accountId: 'gh-1',
        providerId: 'github',
        userId: actor.userId,
        accessToken: 'gho_first_token',
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing();

    const settings = await getAiSettings({
      githubAccounts: container.aiSettings.githubAccounts,
      copilotConnections: container.copilot.connections,
      inspector: fakeInspector(),
      cipher: { encrypt: encryptToken, decrypt: decryptToken },
      providerConfigs: container.aiSettings.providerConfigs,
      mcpTokens: container.aiSettings.mcpTokens,
    })(actor, true);

    expect(settings.mode).toBe('github');
    expect(settings.github.connected).toBe(true);
    expect(settings.github.login).toBe('octocat');
    // The connection row is stored for the worker's runtime resolution.
    const stored = await container.copilot.connections.findByUser(actor.userId);
    expect(stored?.decryptToken()).toBe('gho_first_token');
  });

  it('re-syncs when the GitHub account token changes (re-login)', async () => {
    await database.db
      .update(account)
      .set({ accessToken: 'gho_second_token' })
      .where(eq(account.id, 'acc-1'));

    const settings = await getAiSettings({
      githubAccounts: container.aiSettings.githubAccounts,
      copilotConnections: container.copilot.connections,
      inspector: fakeInspector('octocat2'),
      cipher: { encrypt: encryptToken, decrypt: decryptToken },
      providerConfigs: container.aiSettings.providerConfigs,
      mcpTokens: container.aiSettings.mcpTokens,
    })(actor, true);

    expect(settings.github.login).toBe('octocat2');
    const stored = await container.copilot.connections.findByUser(actor.userId);
    expect(stored?.decryptToken()).toBe('gho_second_token');
  });

  it('refuses a custom provider for GitHub users (Copilot is their runtime)', async () => {
    const result = await saveProviderConfig({
      githubAccounts: container.aiSettings.githubAccounts,
      providerConfigs: container.aiSettings.providerConfigs,
      lister: { list: async () => [] },
      cipher: { encrypt: encryptToken, decrypt: decryptToken },
    })(actor, { provider: 'openai', apiKey: 'sk-test', model: 'gpt-test' });
    expect(result.isErr()).toBe(true);
  });

  it('saves and verifies a custom provider for a credential user', async () => {
    const credentialActor: Actor = { userId: 'user-credential' };
    await database.db
      .insert(user)
      .values({
        id: credentialActor.userId,
        name: 'Credential User',
        email: 'credential@example.com',
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing();

    // The key is verified live by the lister before it is stored.
    let listedKey = '';
    const result = await saveProviderConfig({
      githubAccounts: container.aiSettings.githubAccounts,
      providerConfigs: container.aiSettings.providerConfigs,
      lister: {
        list: async (_provider, key) => {
          listedKey = key;
          return [
            { id: 'model-a', name: 'Model A' },
            { id: 'model-b', name: 'Model B' },
          ];
        },
      },
      cipher: { encrypt: encryptToken, decrypt: decryptToken },
    })(credentialActor, { provider: 'deepseek', apiKey: 'sk-deep', model: 'model-a' });
    expect(result.isOk()).toBe(true);
    expect(listedKey).toBe('sk-deep');

    const settings = await getAiSettings({
      githubAccounts: container.aiSettings.githubAccounts,
      copilotConnections: container.copilot.connections,
      inspector: fakeInspector(),
      cipher: { encrypt: encryptToken, decrypt: decryptToken },
      providerConfigs: container.aiSettings.providerConfigs,
      mcpTokens: container.aiSettings.mcpTokens,
    })(credentialActor, false);
    expect(settings.mode).toBe('custom');
    expect(settings.custom.provider).toBe('deepseek');
    expect(settings.custom.model).toBe('model-a');
    expect(settings.custom.hasKey).toBe(true);

    const stored = await container.aiSettings.providerConfigs.findByUser(credentialActor.userId);
    expect(stored?.decryptKey()).toBe('sk-deep');
  });

  it('runtime factory: GitHub users get Copilot, credential users their provider', async () => {
    const factory = createAgentRuntimeFactory({
      resolveCopilot: async () => ({ token: 'gho_x', model: null }),
      resolveProvider: async () => null,
    });
    expect((await factory(actor.userId)).name).toBe('copilot');

    const providerFactory = createAgentRuntimeFactory({
      resolveCopilot: async () => null,
      resolveProvider: async () => ({ provider: 'deepseek', apiKey: 'sk', model: 'm' }),
    });
    expect((await providerFactory(actor.userId)).name).toBe('deepseek');
  });

  it('MCP tokens resolve back to their owner', async () => {
    const token = generateMcpToken();
    await container.aiSettings.mcpTokens.save(actor.userId, token);
    expect(await container.aiSettings.resolveMcpActor(token)).toEqual({ userId: actor.userId });
    expect(await container.aiSettings.resolveMcpActor('mcp_unknown')).toBeUndefined();
  });
});

describe('project autopilot', () => {
  let projectId = '';

  it('plans and executes a whole project from the project prompt', async () => {
    const created = await container.commands.createProject(actor, {
      name: 'Autopilot Project',
      prompt: 'A 2-scene neon teaser with voice-over.',
    });
    expect(created.isOk()).toBe(true);
    if (created.isOk()) projectId = created.value.id;

    // Without a prompt the queue command refuses.
    const bare = await container.commands.createProject(actor, { name: 'No prompt' });
    expect(bare.isOk()).toBe(true);
    expect(bare.isOk()).toBe(true);
    if (bare.isErr()) return;
    const refused = await container.commands.queueProjectAutopilot(actor, {
      projectId: bare.value.id,
    });
    expect(refused.isErr()).toBe(true);

    const queued = await container.commands.queueProjectAutopilot(actor, { projectId });
    expect(queued.isOk()).toBe(true);

    const autopilot = runProjectAutopilot({
      projects: createProjectRepository(database.db),
      scenes: createSceneRepository(database.db),
      tracks: createTrackRepository(database.db),
      items: createTrackItemRepository(database.db),
      workspace: container.workspace,
      queue: container.queue,
      createScene: container.commands.createScene,
      updateScene: container.commands.updateScene,
      createTrackItem: container.commands.createTrackItem,
      deleteTrackItem: container.commands.deleteTrackItem,
      audioGeneration: { available: true, provider: 'test-local-tts' },
      resolveRuntime: async () => planRuntime({ ...validPlan }),
    });
    const result = await autopilot.execute(
      actor,
      projectId,
      () => undefined,
      new AbortController().signal,
    );
    expect(result.isOk()).toBe(true);

    // Both planned scenes exist with their items, plus the final cut.
    const scenes = await container.queries.listScenes(actor, projectId);
    expect(scenes.map((s) => s.title).sort()).toEqual(['Final Cut', 'Opening', 'Product']);
    for (const scene of scenes) {
      const timeline = await container.queries.getSceneTimeline(actor, scene.id);
      expect(timeline.tracks.flatMap((t) => t.items).length).toBeGreaterThan(0);
    }

    // The final cut holds every content scene as a scene-reference clip,
    // back to back — the project's final renderable output.
    const finalCut = scenes.find((s) => s.title === 'Final Cut');
    expect(finalCut).toBeDefined();
    const finalTimeline = await container.queries.getSceneTimeline(actor, finalCut!.id);
    const refs = finalTimeline.tracks
      .find((t) => t.type === 'video')!
      .items.filter((item) => item.refSceneId !== null)
      .sort((a, b) => a.startFrame - b.startFrame);
    expect(refs).toHaveLength(2);
    expect(refs[0]!.startFrame).toBe(0);
    expect(refs[1]!.startFrame).toBe(refs[0]!.durationInFrames);
    const contentDurations = scenes
      .filter((s) => s.title !== 'Final Cut')
      .reduce((sum, s) => sum + s.durationInFrames, 0);
    expect(finalCut!.durationInFrames).toBe(contentDurations);

    // Generation jobs are queued for every prompt item.
    const jobs = await container.queries.listJobs(actor, projectId, 50);
    expect(jobs.filter((j) => j.kind === 'agent')).toHaveLength(2);
    expect(jobs.filter((j) => j.kind === 'audio')).toHaveLength(1);

    // memory.md keeps the agent's notes for the next run.
    const project = await container.queries.getProject(actor, projectId);
    const memory = await container.workspace.readMemoryFile(project.projectAbsPath);
    expect(memory).toContain('autopilot run');
    expect(memory).toContain('Neon palette everywhere');
  });

  it('parses plans robustly and enforces the caps', () => {
    const plan = parsePlan(
      'Sure! Here is the plan:\n' + JSON.stringify(validPlan) + '\nHope it helps.',
    );
    expect(plan.scenes).toHaveLength(2);

    expect(() =>
      parsePlan(
        JSON.stringify({ ...validPlan, scenes: [...Array(13)].map(() => validPlan.scenes[0]) }),
      ),
    ).toThrow();
    expect(() => parsePlan('no json here')).toThrow();
  });

  it('rejects label-only item prompts with an actionable error', () => {
    const labelOnly = {
      scenes: [
        {
          title: 'Intro',
          durationInFrames: 150,
          items: [{ trackType: 'video', prompt: 'Intro', startFrame: 0, durationInFrames: 150 }],
        },
      ],
    };
    expect(() => parsePlan(JSON.stringify(labelOnly))).toThrow(/bare label/);
    expect(
      parsePlan(
        JSON.stringify({
          ...labelOnly,
          scenes: [
            {
              ...labelOnly.scenes[0]!,
              items: [
                {
                  trackType: 'audio',
                  prompt: 'Hi.',
                  startFrame: 0,
                  durationInFrames: 150,
                },
              ],
            },
          ],
        }),
      ).scenes[0]!.items[0]!.prompt,
    ).toBe('Hi.');
    expect(() =>
      parsePlan(
        JSON.stringify({
          ...labelOnly,
          scenes: [
            {
              ...labelOnly.scenes[0]!,
              items: [
                {
                  trackType: 'audio',
                  prompt: ' ',
                  startFrame: 0,
                  durationInFrames: 150,
                },
              ],
            },
          ],
        }),
      ),
    ).toThrow();
  });
});

const validPlan = {
  scenes: [
    {
      title: 'Opening',
      description: 'Neon logo',
      durationInFrames: 150,
      items: [
        {
          trackType: 'video',
          prompt:
            'Neon wireframe logo reveal: the word PULSE draws itself in magenta over cyan trails, springs to solid white, settles with a soft bloom.',
          startFrame: 0,
          durationInFrames: 150,
        },
        {
          trackType: 'audio',
          prompt: 'The future starts now.',
          startFrame: 0,
          durationInFrames: 150,
        },
      ],
    },
    {
      title: 'Product',
      description: 'Product beauty shot',
      durationInFrames: 150,
      items: [
        {
          trackType: 'video',
          prompt:
            'Product on a dark pedestal, magenta rim light sweeps across the body, slow orbit, specular glints synced to the beat.',
          startFrame: 0,
          durationInFrames: 150,
        },
      ],
    },
  ],
  memoryNotes: 'Neon palette everywhere',
};

describe('built-in MCP server', () => {
  it('exposes the studio as MCP tools and answers calls', async () => {
    const server = createStudioMcpServer(container, actor);
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'list_projects',
        'get_project',
        'create_project',
        'update_project_prompt',
        'update_project',
        'delete_project',
        'get_scene',
        'update_scene',
        'delete_scene',
        'list_scene_files',
        'read_scene_file',
        'update_item',
        'update_item_effects',
        'update_item_settings',
        'delete_item',
        'update_track',
        'list_effects',
        'upload_asset',
        'delete_asset',
        'write_item_code',
        'render_still',
        'get_still',
        'assemble_final_cut',
        'wait_for_job',
        'cancel_job',
        'recover_jobs',
        'render_scene',
        'render_project',
        'get_render',
        'download_render',
        'update_project',
        'delete_project',
        'get_scene',
        'update_scene',
        'delete_scene',
        'list_scene_files',
        'read_scene_file',
        'update_item',
        'update_item_effects',
        'update_item_settings',
        'delete_item',
        'update_track',
        'list_effects',
        'upload_asset',
        'delete_asset',
        'write_item_code',
        'render_still',
        'get_still',
        'assemble_final_cut',
        'wait_for_job',
        'cancel_job',
        'recover_jobs',
        'render_scene',
        'render_project',
        'get_render',
        'download_render',
        'read_memory',
        'write_memory',
        'create_scene',
        'create_track_item',
        'update_item_prompt',
        'generate_item',
        'autopilot_project',
        'get_job',
        'list_jobs',
        'list_assets',
      ]),
    );

    const created = await client.callTool({
      name: 'create_project',
      arguments: { name: 'MCP Project', prompt: 'Made over MCP' },
    });
    const text = (created.content as { type: string; text: string }[])[0]?.text ?? '';
    const { projectId: mcpProjectId } = JSON.parse(text) as { projectId: string };
    expect(mcpProjectId).toBeTruthy();

    const memory = await client.callTool({
      name: 'write_memory',
      arguments: { projectId: mcpProjectId, content: '# Memory over MCP' },
    });
    expect(memory.isError).toBeFalsy();

    const project = await client.callTool({
      name: 'get_project',
      arguments: { projectId: mcpProjectId },
    });
    const projectText = (project.content as { type: string; text: string }[])[0]?.text ?? '';
    const parsed = JSON.parse(projectText) as { prompt: string; memory: string | null };
    expect(parsed.prompt).toBe('Made over MCP');
    expect(parsed.memory).toContain('Memory over MCP');

    const unknown = await client.callTool({
      name: 'get_project',
      arguments: { projectId: 'does-not-exist' },
    });
    expect(unknown.isError).toBe(true);

    const scene = await client.callTool({
      name: 'create_scene',
      arguments: { projectId: mcpProjectId, title: 'MCP Scene', durationInFrames: 300 },
    });
    const sceneText = (scene.content as { type: string; text: string }[])[0]?.text ?? '';
    const { sceneId } = JSON.parse(sceneText) as { sceneId: string };

    // A bare label is refused with guidance, not stored as an empty clip.
    const labelOnly = await client.callTool({
      name: 'create_track_item',
      arguments: { sceneId, trackType: 'video', prompt: 'Intro' },
    });
    expect(labelOnly.isError).toBe(true);
    expect((labelOnly.content as { type: string; text: string }[])[0]?.text).toMatch(
      /bare label, not a creative brief/,
    );

    const briefed = await client.callTool({
      name: 'create_track_item',
      arguments: {
        sceneId,
        trackType: 'video',
        prompt:
          'Bold opening title: the words MADE OVER MCP slide in from the left with spring easing, cyan on near-black, subtle grain, holds center.',
      },
    });
    expect(briefed.isError).toBeFalsy();

    await client.close();
  });
});
