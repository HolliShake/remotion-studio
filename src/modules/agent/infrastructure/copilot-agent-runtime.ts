import {
  CopilotClient,
  CopilotSession,
  defineTool,
  type SessionEvent,
  type Tool,
} from '@github/copilot-sdk';
import type { AgentRuntime, AgentStreamEvent, AgentTask } from '../application/ports';
import { logger } from '@/server/logger';

export interface CopilotRuntimeOptions {
  /** GitHub token: a user's stored connection or the server default. */
  gitHubToken: string;
  /** Model id from the subscription list; null uses the runtime default. */
  model?: string | null;
}

/**
 * First adapter: GitHub Copilot SDK (generally available, bundles the
 * Copilot CLI runtime). It signs in with a token such as a user's stored
 * connection; all imports stay inside this one adapter because the SDK is
 * being renamed to Microsoft Copilot SDK.
 */
export const createCopilotAgentRuntime = (options: CopilotRuntimeOptions): AgentRuntime => ({
  name: 'copilot',

  async *run(task: AgentTask, signal: AbortSignal): AsyncIterable<AgentStreamEvent> {
    const client = new CopilotClient({
      logLevel: 'none',
    });

    const tools: Tool[] = task.tools.map(
      (agentTool) =>
        defineTool(agentTool.name, {
          description: agentTool.description,
          parameters: agentTool.inputSchema,
          handler: (args: unknown) => agentTool.execute(args, signal),
          // Our own tools run without a permission prompt; everything else is
          // denied by the permission handler below.
          skipPermission: true,
        }) as Tool,
    );

    const session: CopilotSession = await client.createSession({
      gitHubToken: options.gitHubToken,
      ...(options.model ? { model: options.model } : {}),
      tools,
      systemMessage: { mode: 'replace', content: task.systemPrompt },
      onPermissionRequest: async () => ({
        // Give the agent no shell and no package install; only the tools
        // above are allowed.
        kind: 'reject',
        feedback: 'This studio only allows the provided file and render tools.',
      }),
    });

    const events: AgentStreamEvent[] = [];
    let finalMessage = '';
    const toolNamesByCallId = new Map<string, string>();
    const forward = (event: SessionEvent): void => {
      if (event.type === 'tool.execution_start') {
        toolNamesByCallId.set(event.data.toolCallId, event.data.toolName);
        events.push({ type: 'tool', tool: event.data.toolName });
      } else if (event.type === 'tool.execution_complete') {
        events.push({
          type: 'tool',
          tool: toolNamesByCallId.get(event.data.toolCallId) ?? 'tool',
          result: String(event.data.result ?? '').slice(0, 400),
        });
      } else if (event.type === 'assistant.message') {
        const content: unknown = event.data.content;
        let text = '';
        if (typeof content === 'string') {
          text = content;
        } else if (Array.isArray(content)) {
          text = content
            .map((part) =>
              typeof part === 'string'
                ? part
                : part && typeof part === 'object' && 'text' in part
                  ? String((part as { text?: unknown }).text ?? '')
                  : '',
            )
            .join(' ');
        }
        if (text.trim().length > 0) {
          if (task.responseMode === 'complete') {
            finalMessage = text;
          } else {
            events.push({ type: 'status', message: text.slice(0, 2000) });
          }
        }
      }
    };
    session.on(forward);

    // Cancelling must stop the model, or it keeps spending premium requests.
    const abort = (): void => {
      void session.abort().catch(() => undefined);
    };
    signal.addEventListener('abort', abort, { once: true });

    try {
      signal.throwIfAborted();
      await session.sendAndWait({ prompt: task.userPrompt }, 1000 * 60 * 10);
    } finally {
      signal.removeEventListener('abort', abort);
      await session.disconnect().catch((error: unknown) => {
        logger.debug({ error }, 'copilot session disconnect failed');
      });
      // Each client spawns a CLI process; stop it so they do not pile up.
      try {
        await client.stop();
      } catch (error) {
        logger.debug({ error }, 'copilot client stop failed');
      }
    }

    for (const event of events) {
      yield event;
    }
    if (task.responseMode === 'complete' && finalMessage) {
      yield { type: 'status', message: finalMessage };
    }
  },
});
