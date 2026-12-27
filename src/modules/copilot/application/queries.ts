import { BadRequestError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import type { CopilotConnectionDTO, CopilotModelDTO } from '../domain/copilot';
import type { CopilotConnectionStore, CopilotTokenInspector } from './ports';

export const getCopilotConnection =
  (deps: { connections: CopilotConnectionStore }) =>
  async (actor: Actor): Promise<CopilotConnectionDTO> => {
    const row = await deps.connections.findByUser(actor.userId);
    return row
      ? { connected: true, login: row.login, modelId: row.modelId }
      : { connected: false, login: null, modelId: null };
  };

/** Refreshes the live model list of the user's subscription. */
export const getCopilotModels =
  (deps: { connections: CopilotConnectionStore; inspector: CopilotTokenInspector }) =>
  async (actor: Actor): Promise<{ login: string; models: CopilotModelDTO[] }> => {
    const row = await deps.connections.findByUser(actor.userId);
    if (!row) throw new BadRequestError('Connect GitHub Copilot first.');
    const inspection = await deps.inspector.inspect(row.decryptToken());
    return { login: inspection.login, models: inspection.models };
  };
