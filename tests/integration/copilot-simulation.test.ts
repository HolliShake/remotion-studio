import { beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { user } from '@/server/db/schema';
import { createCopilotConnectionStore } from '@/modules/copilot/infrastructure/copilot-connection-store';
import { encryptToken, decryptToken } from '@/modules/copilot/infrastructure/copilot-token-cipher';
import { getCopilotModels } from '@/modules/copilot/application/queries';
import { selectCopilotModel } from '@/modules/copilot/application/commands';
import { createAgentRuntimeFactory } from '@/modules/agent/infrastructure/runtime-factory';
import {
  SIMULATED_COPILOT_LOGIN,
  SIMULATED_COPILOT_TOKEN,
  simulatedCopilotModelDTOs,
} from '@/modules/copilot/domain/simulation';
import type { CopilotTokenInspector } from '@/modules/copilot/application/ports';
import type { Actor } from '@/shared/types';

/**
 * The simulated Copilot subscription through the app's own API surface:
 * model listing without a connection, selecting a model creating the
 * simulated connection, and the runtime factory picking the simulated
 * chat runtime from that stored connection.
 */

let database: StudioDatabase;
const actor: Actor = { userId: 'user-copilot-sim' };

const offlineInspector: CopilotTokenInspector = {
  inspect: async () => {
    throw new Error('no network: real Copilot must not be contacted in this test');
  },
};

beforeAll(async () => {
  database = createDatabase(process.env.DATABASE_PATH!);
  await database.db
    .insert(user)
    .values({
      id: actor.userId,
      name: 'Copilot Sim User',
      email: 'copilot-sim@example.com',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing();
});

describe('simulated copilot models over the API query layer', () => {
  it('lists the simulated catalog without any stored connection', async () => {
    const connections = createCopilotConnectionStore(database.db);
    const models = await getCopilotModels({
      connections,
      inspector: offlineInspector,
      simulation: { enabled: true },
    })(actor);
    expect(models.login).toBe(SIMULATED_COPILOT_LOGIN);
    expect(models.models).toHaveLength(simulatedCopilotModelDTOs().length);
    expect(models.models.map((model) => model.id)).toContain('gpt-4.1');
  });

  it('fails without simulation enabled (the real Copilot requirement stands)', async () => {
    const connections = createCopilotConnectionStore(database.db);
    await expect(
      getCopilotModels({
        connections,
        inspector: offlineInspector,
        simulation: { enabled: false },
      })(actor),
    ).rejects.toThrow('Connect GitHub Copilot first');
  });
});

describe('selecting a model creates the simulated connection', () => {
  it('stores a simulated connection row whose token the runtime recognizes', async () => {
    const connections = createCopilotConnectionStore(database.db);
    const cipher = { encrypt: encryptToken, decrypt: decryptToken };
    await selectCopilotModel({
      connections,
      cipher,
      simulation: { enabled: true },
    })(actor, 'claude-sonnet-4.5');

    const row = await connections.findByUser(actor.userId);
    expect(row).toBeDefined();
    expect(row!.login).toBe(SIMULATED_COPILOT_LOGIN);
    expect(row!.modelId).toBe('claude-sonnet-4.5');
    expect(row!.decryptToken()).toBe(SIMULATED_COPILOT_TOKEN);
  });

  it('refuses model selection without a connection when simulation is off', async () => {
    const otherActor: Actor = { userId: 'user-copilot-sim-off' };
    await expect(
      selectCopilotModel({
        connections: createCopilotConnectionStore(database.db),
        cipher: { encrypt: encryptToken },
        simulation: { enabled: false },
      })(otherActor, 'gpt-4.1'),
    ).rejects.toThrow('Connect GitHub Copilot before choosing a model');
  });
});

describe('the runtime factory runs the simulated chat runtime', () => {
  it('picks copilot-sim:<model> for the stored simulated connection', async () => {
    const connections = createCopilotConnectionStore(database.db);
    // From the previous test: the simulated row with claude-sonnet-4.5.
    const row = await connections.findByUser(actor.userId);
    const runtime = await createAgentRuntimeFactory({
      resolveCopilot: async () => (row ? { token: row.decryptToken(), model: row.modelId } : null),
      resolveProvider: async () => null,
    })(actor.userId);
    expect(runtime.name).toBe('copilot-sim:claude-sonnet-4.5');
  });

  it('still prefers the real Copilot token when one is stored', async () => {
    const githubActor: Actor = { userId: 'user-real-copilot' };
    const runtime = await createAgentRuntimeFactory({
      resolveCopilot: async () => ({ token: 'gho_realtoken123', model: null }),
      resolveProvider: async () => null,
    })(githubActor.userId);
    expect(runtime.name).toBe('copilot');
  });
});
