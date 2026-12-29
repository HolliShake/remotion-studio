import type { Job } from '@/server/db/schema';

/**
 * An agent job whose component came from an MCP client (`write_item_code`),
 * not from a model. Retrying it is pointless: the failed attempt rolled the
 * item folder back, so every retry would only find the component missing —
 * the client reads the error and resubmits a fixed version instead.
 */
export const isMcpAuthoredJob = (row: Pick<Job, 'kind' | 'payload'>): boolean =>
  row.kind === 'agent' && ((row.payload ?? {}) as Record<string, unknown>).author === 'mcp';
