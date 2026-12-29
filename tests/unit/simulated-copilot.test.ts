import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  parseSimulatedBrief,
  simulatedItemComponent,
  simulatedPlan,
} from '@/modules/agent/infrastructure/simulated-copilot-templates';
import { createSimulatedCopilotRuntime } from '@/modules/agent/infrastructure/simulated-copilot-runtime';
import type { AgentTask, AgentTool } from '@/modules/agent/application/ports';
import {
  DEFAULT_SIMULATED_COPILOT_MODEL,
  SIMULATED_COPILOT_MODELS,
  resolveSimulatedCopilotModel,
} from '@/modules/copilot/domain/simulation';

/**
 * The simulated Copilot runtime: it behaves like the chat a real Copilot
 * subscription gives (narrated turns, tool calls, the write_file contract)
 * and generates real, deterministic components — including three.js clips.
 */

const gpt = resolveSimulatedCopilotModel(DEFAULT_SIMULATED_COPILOT_MODEL);

const tool = (
  name: string,
  execute: (args: unknown) => Promise<unknown> = async () => undefined,
): AgentTool => ({
  name,
  description: name,
  inputSchema: z.object({}),
  execute,
});

const collect = async (
  task: AgentTask,
): Promise<{ events: string[]; writes: [string, string][] }> => {
  const writes: [string, string][] = [];
  const events: string[] = [];
  const writeTool: AgentTool = {
    name: 'write_file',
    description: 'write',
    inputSchema: z.object({ path: z.string(), content: z.string() }),
    execute: async (args) => {
      const { path, content } = args as { path: string; content: string };
      writes.push([path, content]);
      return { ok: true };
    },
  };
  const taskWithTools: AgentTask = {
    ...task,
    tools: [writeTool, tool('get_scene_context'), tool('typecheck_scene'), tool('render_still')],
  };
  const runtime = createSimulatedCopilotRuntime();
  for await (const event of runtime.run(taskWithTools, new AbortController().signal)) {
    if (event.type === 'status') events.push(`status: ${event.message.slice(0, 40)}`);
    if (event.type === 'tool') events.push(`tool: ${event.tool}`);
  }
  return { events, writes };
};

describe('simulated copilot model catalog', () => {
  it('lists real Copilot chat models with capabilities', () => {
    const ids = SIMULATED_COPILOT_MODELS.map((model) => model.id);
    expect(ids).toContain('gpt-4.1');
    expect(ids).toContain('claude-sonnet-4.5');
    expect(ids).toContain('gemini-2.5-pro');
    expect(SIMULATED_COPILOT_MODELS.find((model) => model.id === 'o4-mini')?.reasoningEffort).toBe(
      true,
    );
  });

  it('resolves unknown model ids to the default', () => {
    expect(resolveSimulatedCopilotModel('does-not-exist').id).toBe(DEFAULT_SIMULATED_COPILOT_MODEL);
  });
});

describe('simulated copilot brief parsing', () => {
  it('detects 3D intent and hero objects from the prompt', () => {
    const table = parseSimulatedBrief('A rotating 3D coffee table product shot', gpt);
    expect(table.wants3d).toBe(true);
    expect(table.hero).toBe('table');

    const sphere = parseSimulatedBrief('An orbiting planet in deep space', gpt);
    expect(sphere.wants3d).toBe(true);
    expect(sphere.hero).toBe('sphere');

    const flat = parseSimulatedBrief('A bold kinetic headline', gpt);
    expect(flat.wants3d).toBe(false);
  });

  it('derives the same brief for the same prompt+model (deterministic)', () => {
    const a = parseSimulatedBrief('A rotating 3D cube', gpt);
    const b = parseSimulatedBrief('A rotating 3D cube', gpt);
    expect(a.palette.primary).toBe(b.palette.primary);
  });
});

describe('simulated copilot runtime', () => {
  it('writes a real three.js component for a 3D brief', async () => {
    const { events, writes } = await collect({
      systemPrompt: '',
      userPrompt: '',
      prompt: 'A 3D rotating cube with studio lighting',
      tools: [],
      maxTurns: 10,
    });
    const [path, code] = writes[0]!;
    expect(path).toBe('index.tsx');
    expect(code).toContain("import { ThreeCanvas } from '@remotion/three'");
    expect(code).toContain('useCurrentFrame()');
    expect(code).not.toContain('Math.random');
    // Chat-like behaviour: the model narrates and calls the tools in order.
    expect(events.some((line) => line.startsWith('status:'))).toBe(true);
    expect(events).toContain('tool: get_scene_context');
    expect(events).toContain('tool: write_file');
    expect(events).toContain('tool: typecheck_scene');
    expect(events).toContain('tool: render_still');
  });

  it('writes a kinetic-typography component for a 2D brief', async () => {
    const { writes } = await collect({
      systemPrompt: '',
      userPrompt: '',
      prompt: 'A bold headline card with a subline',
      tools: [],
      maxTurns: 10,
    });
    const code = writes[0]![1];
    expect(code).not.toContain('@remotion/three');
    expect(code).toContain('wordEnter');
  });

  it('names itself after the selected simulated model', () => {
    const runtime = createSimulatedCopilotRuntime({ model: 'claude-sonnet-4.5' });
    expect(runtime.name).toBe('copilot-sim:claude-sonnet-4.5');
    expect(createSimulatedCopilotRuntime().name).toBe(
      `copilot-sim:${DEFAULT_SIMULATED_COPILOT_MODEL}`,
    );
  });

  it('answers planning tasks with a deterministic plan', async () => {
    const runtime = createSimulatedCopilotRuntime();
    const events: string[] = [];
    for await (const event of runtime.run(
      {
        systemPrompt: '',
        userPrompt: '',
        prompt: 'User project prompt:\nA 3D spinning cube teaser\n\nRespond with JSON.',
        tools: [],
        maxTurns: 10,
      },
      new AbortController().signal,
    )) {
      if (event.type === 'status') events.push(event.message);
    }
    const plan = JSON.parse(events[0]!);
    expect(plan.scenes).toHaveLength(1);
    expect(plan.scenes[0].items[0].prompt).toContain('3D showcase');
  });
});

describe('simulated component quality gates', () => {
  it('generated 2D and 3D components are strongly typed and frame-driven', () => {
    const three = simulatedItemComponent(
      parseSimulatedBrief('A 3D spinning table with warm light', gpt),
      gpt,
    );
    expect(three).toContain('React.FC');
    expect(three).toContain('export default Item');
    expect(three).toContain('interpolate(');
    expect(three).toContain('spring({');

    const flat = simulatedItemComponent(parseSimulatedBrief('Just a headline', gpt), gpt);
    expect(flat).toContain('export default Item');
    expect(flat).toContain("from 'remotion'");
  });

  it('plans do not queue audio items (no TTS dependency)', () => {
    const plan = JSON.parse(simulatedPlan('A cinematic teaser', gpt));
    expect(
      plan.scenes[0].items.every((item: { trackType: string }) => item.trackType === 'video'),
    ).toBe(true);
  });
});
