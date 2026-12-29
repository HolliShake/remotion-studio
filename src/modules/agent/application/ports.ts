import type { z } from 'zod';
import type { TrackItemState } from '@/modules/timeline/domain/track-item';
import type { TrackType } from '@/modules/timeline/domain/track';
import type { SceneEntity } from '@/modules/scenes/domain/scene';

export interface AgentTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodType;
  execute(args: unknown, signal: AbortSignal): Promise<unknown>;
}

export interface AgentTask {
  /** The system prompt: Remotion rules and the file contract. */
  systemPrompt: string;
  /** The user prompt for this run (includes the item prompt and repair feedback). */
  userPrompt: string;
  /** The raw item prompt, for deterministic runtimes. */
  prompt: string;
  tools: AgentTool[];
  maxTurns: number;
  /** Preserve the final model response in full for structured-output consumers. */
  responseMode?: 'complete';
}

export type AgentStreamEvent =
  | { type: 'status'; message: string }
  | { type: 'tool'; tool: string; input?: unknown; result?: unknown; error?: string };

/**
 * The orchestrator's own application service; Copilot or AI SDK only runs
 * the model loop behind this port.
 */
export interface AgentRuntime {
  readonly name: string;
  run(task: AgentTask, signal: AbortSignal): AsyncIterable<AgentStreamEvent>;
  /**
   * Whether the orchestrator may feed compiler/render errors back to the
   * runtime and run it again (the repair loop). Runtimes that cannot change
   * their output between attempts — code authored by an external MCP client —
   * set this to false and are run exactly once.
   */
  readonly repairable?: boolean;
}

export interface SceneContext {
  scene: SceneEntity;
  item: TrackItemState;
  projectAbsPath: string;
  projectId: string;
  /** Owner of the project — picks whose Copilot connection generates. */
  userId: string;
  trackType: TrackType;
  /** Built-in effect ids selected on this item. */
  effects: string[];
  neighbors: {
    itemId: string;
    startFrame: number;
    durationInFrames: number;
    prompt: string | null;
    source: string;
  }[];
  mentionedAssets: {
    id: string;
    name: string;
    kind: string;
    durationMs: number | null;
    relativePath: string;
  }[];
  itemAsset: { name: string; kind: string; durationMs: number | null; relativePath: string } | null;
}

export interface SceneContextLoader {
  loadByItem(itemId: string): Promise<SceneContext | undefined>;
}

export interface TypeCheckResult {
  ok: boolean;
  errors: { file: string; line: number; message: string }[];
}

export interface TypeChecker {
  checkScene(projectAbsPath: string, sceneSlug: string): Promise<TypeCheckResult>;
}

export interface StillRenderer {
  /**
   * Renders one frame so the model (or the UI) can inspect it. Throws when
   * the scene cannot render.
   */
  renderStill(input: {
    projectAbsPath: string;
    sceneSlug: string;
    sceneId: string;
    frame: number;
  }): Promise<string>;
}
