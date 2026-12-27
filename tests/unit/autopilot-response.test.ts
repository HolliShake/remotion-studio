import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LanguageModel } from 'ai';
import type { AgentStreamEvent, AgentTask } from '@/modules/agent/application/ports';
import { createCopilotAgentRuntime } from '@/modules/agent/infrastructure/copilot-agent-runtime';
import { createModelAgentRuntime } from '@/modules/agent/infrastructure/model-agent-runtime';
import { parsePlan } from '@/modules/autopilot/application/autopilot';

const mocks = vi.hoisted(() => ({
  response: '',
}));

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: vi.fn(async () => ({ text: mocks.response, steps: [] })),
}));

vi.mock('@github/copilot-sdk', () => ({
  defineTool: vi.fn(),
  CopilotClient: class {
    async createSession() {
      let listener: (event: unknown) => void = () => undefined;
      return {
        on: (callback: (event: unknown) => void) => {
          listener = callback;
        },
        sendAndWait: async () => {
          listener({ type: 'assistant.message', data: { content: 'Preparing the plan.' } });
          listener({ type: 'assistant.message', data: { content: mocks.response } });
        },
        disconnect: async () => undefined,
      };
    }
  },
}));

const task: AgentTask = {
  systemPrompt: 'Plan a video',
  userPrompt: 'Plan a video',
  prompt: 'Plan a video',
  tools: [],
  maxTurns: 2,
  responseMode: 'complete',
};

const collect = async (events: AsyncIterable<AgentStreamEvent>) => {
  const result: AgentStreamEvent[] = [];
  for await (const event of events) result.push(event);
  return result;
};

describe('complete autopilot responses', () => {
  beforeEach(() => {
    mocks.response = JSON.stringify({
      scenes: [
        {
          title: 'Long plan',
          durationInFrames: 300,
          items: Array.from({ length: 3 }, (_, index) => ({
            trackType: 'video',
            prompt: 'Long clip description. '.repeat(30),
            startFrame: index * 100,
            durationInFrames: 100,
          })),
        },
      ],
    });
    expect(mocks.response.length).toBeGreaterThan(2000);
  });

  it('passes the complete final Copilot message to the planner', async () => {
    const runtime = createCopilotAgentRuntime({ gitHubToken: 'test-token' });
    const events = await collect(runtime.run(task, new AbortController().signal));
    expect(events).toEqual([{ type: 'status', message: mocks.response }]);
    expect(parsePlan((events[0] as { message: string }).message).scenes[0]?.items).toHaveLength(3);
  });

  it('passes the complete AI SDK response to the planner', async () => {
    const runtime = createModelAgentRuntime({ name: 'test', model: {} as LanguageModel });
    const events = await collect(runtime.run(task, new AbortController().signal));
    expect(events).toEqual([{ type: 'status', message: mocks.response }]);
    expect(parsePlan((events[0] as { message: string }).message).scenes[0]?.items).toHaveLength(3);
  });

  it('keeps ordinary status messages bounded', async () => {
    const runtime = createModelAgentRuntime({ name: 'test', model: {} as LanguageModel });
    const events = await collect(
      runtime.run({ ...task, responseMode: undefined }, new AbortController().signal),
    );
    expect((events[0] as { message: string }).message).toHaveLength(400);
  });

  it('reports invalid JSON as an actionable planning error', () => {
    expect(() => parsePlan('{"scenes":[{"title":"bad"} {"title":"missing comma"}]}')).toThrow(
      'The planning agent returned invalid JSON',
    );
  });
});
