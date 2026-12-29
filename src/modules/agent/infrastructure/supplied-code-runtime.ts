import type { AgentRuntime, AgentStreamEvent, AgentTask } from '../application/ports';
import { ITEM_ENTRY_FILE } from '../domain/agent';

/**
 * The runtime for clips authored over MCP (`write_item_code`): the external
 * agent — Claude Desktop, Cursor, any MCP client — wrote the component, so
 * there is no model loop here. The clip still goes through the exact same
 * verification every generated clip goes through: typecheck, a rendered
 * still, timeline compile and the git commit (all done by the orchestrator).
 *
 * The code is never repaired in place: the client gets the compiler or
 * render errors from the job events and resubmits a fixed component.
 */
export const SUPPLIED_CODE_RUNTIME_NAME = 'mcp-client';

export const createSuppliedCodeRuntime = (): AgentRuntime => ({
  name: SUPPLIED_CODE_RUNTIME_NAME,

  /** The client resubmits on failure; the orchestrator must not retry as-is. */
  repairable: false,

  async *run(_task: AgentTask, signal: AbortSignal): AsyncIterable<AgentStreamEvent> {
    // The orchestrator owns verification (typecheck, still, compile, commit)
    // and runs it right after this loop — nothing to repeat here.
    yield { type: 'status', message: 'Verifying the component supplied over MCP.' };
    if (signal.aborted) return;
    yield {
      type: 'status',
      message: `Checking ${ITEM_ENTRY_FILE}: typecheck, then a rendered still.`,
    };
  },
});
