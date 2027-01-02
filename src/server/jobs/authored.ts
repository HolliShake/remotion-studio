import type { Job } from '@/server/db/schema';

/**
 * An agent job whose component came from an MCP client (`write_item_code`),
 * not from a model. The worker runs it on the supplied-code runtime, which
 * verifies once and never repairs: the client reads the diagnostics from the
 * job events and resubmits a fixed component instead of relying on retries.
 */
export const isMcpAuthoredJob = (row: Pick<Job, 'kind' | 'payload'>): boolean =>
  row.kind === 'agent' && ((row.payload ?? {}) as Record<string, unknown>).author === 'mcp';
