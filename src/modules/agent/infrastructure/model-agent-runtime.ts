import { generateText, stepCountIs, tool as aiTool, type LanguageModel, type ToolSet } from 'ai';
import type { AgentRuntime, AgentStreamEvent, AgentTask } from '../application/ports';

/**
 * One adapter for every AI SDK provider (anthropic, openai, deepseek,
 * gemini): the caller passes a ready LanguageModel, the loop is shared.
 */
export const createModelAgentRuntime = (options: {
  name: string;
  model: LanguageModel;
}): AgentRuntime => ({
  name: options.name,

  async *run(task: AgentTask, signal: AbortSignal): AsyncIterable<AgentStreamEvent> {
    const tools: ToolSet = Object.fromEntries(
      task.tools.map((agentTool) => [
        agentTool.name,
        aiTool({
          description: agentTool.description,
          inputSchema: agentTool.inputSchema,
          execute: async (input: unknown) => agentTool.execute(input, signal),
        }),
      ]),
    );

    const result = await generateText({
      model: options.model,
      system: task.systemPrompt,
      prompt: task.userPrompt,
      tools,
      stopWhen: stepCountIs(task.maxTurns),
      abortSignal: signal,
    });

    for (const step of result.steps) {
      for (const call of step.toolCalls) {
        yield { type: 'tool', tool: call.toolName, input: call.input };
      }
      for (const toolResult of step.toolResults) {
        yield {
          type: 'tool',
          tool: toolResult.toolName,
          result: JSON.stringify(toolResult.output)?.slice(0, 400),
        };
      }
    }
    yield {
      type: 'status',
      message:
        (task.responseMode === 'complete' ? result.text : result.text.slice(0, 400)) ||
        (task.responseMode === 'complete' ? '' : `The ${options.name} runtime finished.`),
    };
  },
});
