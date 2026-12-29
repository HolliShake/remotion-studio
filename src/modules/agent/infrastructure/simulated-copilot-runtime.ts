import type { AgentRuntime, AgentStreamEvent, AgentTask } from '../application/ports';
import {
  resolveSimulatedCopilotModel,
  type SimulatedCopilotModel,
} from '@/modules/copilot/domain/simulation';
import {
  parseSimulatedBrief,
  simulatedItemComponent,
  simulatedItemEntryPath,
  simulatedPlan,
} from './simulated-copilot-templates';

/**
 * Simulated GitHub Copilot chat runtime: the app's fourth agent runtime
 * (besides copilot, anthropic and the local template). It behaves like the
 * Copilot SDK session a real subscription gives — a chat that narrates what
 * it is doing, explores the scene through the same safe tools, writes the
 * item component, typechecks and render-verifies it — but runs fully
 * offline and deterministic, so the whole studio (model list, model
 * selection, generation, 3D clips) can be exercised through the app's API
 * without a GitHub token.
 */
export interface SimulatedCopilotRuntimeOptions {
  /** Model id from the simulated subscription; null uses the default. */
  model?: string | null;
}

const findTool = (task: AgentTask, name: string) => task.tools.find((tool) => tool.name === name);

/** Model personas: how the simulated chat talks, per model family. */
const persona = (model: SimulatedCopilotModel): { opener: string; thinker: string | null } => {
  if (model.reasoningEffort) {
    return {
      opener: `${model.name} online. Reasoning about the brief first, then I will write the clip.`,
      thinker:
        'Reasoning: composition → one hero element, supporting text clearly smaller; frame-driven motion only.',
    };
  }
  if (model.provider === 'anthropic') {
    return {
      opener: `${model.name} here — reading the brief and matching the scene's style before writing.`,
      thinker:
        'Sketching the hierarchy: headline as the hero, subline one step quieter, one palette throughout.',
    };
  }
  return {
    opener: `${model.name} ready. I will look at the scene, then write the item component.`,
    thinker: null,
  };
};

export const createSimulatedCopilotRuntime = (
  options: SimulatedCopilotRuntimeOptions = {},
): AgentRuntime => {
  const model = resolveSimulatedCopilotModel(options.model);

  return {
    name: `copilot-sim:${model.id}`,

    async *run(task: AgentTask, signal: AbortSignal): AsyncIterable<AgentStreamEvent> {
      const writeTool = findTool(task, 'write_file');
      if (!writeTool) {
        // Planning task (project autopilot): answer with a deterministic plan.
        yield { type: 'status', message: simulatedPlan(task.prompt, model) };
        return;
      }

      const stopped = (): boolean => signal.aborted;
      const runTool = async (
        name: string,
        args: Record<string, unknown>,
      ): Promise<AgentStreamEvent[]> => {
        const tool = findTool(task, name);
        if (!tool) return [];
        const events: AgentStreamEvent[] = [{ type: 'tool', tool: name, input: args }];
        try {
          const result = await tool.execute(args, signal);
          events.push({
            type: 'tool',
            tool: name,
            result: result === undefined ? undefined : String(JSON.stringify(result)).slice(0, 400),
          });
        } catch (error) {
          events.push({
            type: 'tool',
            tool: name,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return events;
      };

      const { opener, thinker } = persona(model);
      yield { type: 'status', message: opener };
      if (stopped()) return;

      // Like a real chat model: inspect the scene before writing code.
      for (const event of await runTool('get_scene_context', {})) yield event;
      if (stopped()) return;
      if (thinker) {
        yield { type: 'status', message: thinker };
      }

      const brief = parseSimulatedBrief(task.prompt, model);
      yield {
        type: 'status',
        message: brief.wants3d
          ? `The brief calls for real 3D — building a lit three.js scene (${brief.hero} as the hero) that rotates with the frame.`
          : 'No 3D needed — building an art-directed kinetic-typography clip with a staggered word reveal.',
      };

      // Write the component through the same tool a model uses.
      const code = simulatedItemComponent(brief, model);
      const writeEvents = await runTool('write_file', {
        path: simulatedItemEntryPath,
        content: code,
      });
      for (const event of writeEvents) yield event;
      if (stopped()) return;

      // Verify like a model that follows the process rules.
      yield { type: 'status', message: 'Component written — typechecking it now.' };
      for (const event of await runTool('typecheck_scene', {})) yield event;
      if (stopped()) return;
      for (const event of await runTool('render_still', {})) yield event;

      yield {
        type: 'status',
        message: `The clip typechecks and renders. Done: ${brief.wants3d ? 'three.js scene' : 'kinetic typography'} for "${brief.headline}" (${model.name}, simulated).`,
      };
    },
  };
};
