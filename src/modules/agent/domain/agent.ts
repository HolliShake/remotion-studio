import { z } from 'zod';

/** Feed typecheck/still errors back to the model at most 3 times. */
export const MAX_REPAIR_ATTEMPTS = 3;

/** Cap turns, time and tokens; the orchestrator enforces turns, adapters cap output. */
export const MAX_AGENT_TURNS = 30;

/** The agent owns exactly one folder: `src/items/<itemId>/`. */
export const ITEM_ENTRY_FILE = 'index.tsx';

export const TOOL_SCHEMAS = {
  list_files: z.object({ path: z.string().optional() }),
  read_file: z.object({ path: z.string() }),
  search_files: z.object({ pattern: z.string(), path: z.string().optional() }),
  write_file: z.object({ path: z.string(), content: z.string() }),
  edit_file: z.object({ path: z.string(), find: z.string(), replace: z.string() }),
  create_directory: z.object({ path: z.string() }),
  move_path: z.object({ from: z.string(), to: z.string() }),
  delete_path: z.object({ path: z.string() }),
  get_scene_context: z.object({}),
  typecheck_scene: z.object({}),
  render_still: z.object({ frame: z.number().int().min(0).optional() }),
} as const;

export type ToolName = keyof typeof TOOL_SCHEMAS;

/**
 * The file contract: the model writes React components for one track item.
 * Rules mirror Remotion best practices so a resize rescales the animation.
 */
export const AGENT_SYSTEM_PROMPT = `You are a Remotion component engineer working inside a video studio.
You implement ONE track item of a scene. The database owns the timeline; you only write code for your item.

## File contract
- You MUST create the entry file \`src/items/<itemId>/index.tsx\`.
- It MUST default-export a React component (no props).
- Read the item's length from \`useVideoConfig()\` — never hardcode durations — so a resize rescales your animation.
- You may create extra files next to index.tsx inside the item folder and import them relatively.
- Allowed imports ONLY: \`remotion\`, \`react\`, the official effect packages (\`@remotion/transitions\`, \`@remotion/motion-blur\`, \`@remotion/noise\`, \`@remotion/paths\`, \`@remotion/shapes\`) and relative files inside your item folder.
- No network requests, no filesystem access, no environment variables, no dynamic requires.

## Remotion rules
- \`useCurrentFrame()\` drives animation; \`spring()\` for entrances; \`interpolate()\` with explicit input/output ranges and clamping for exits.
- Compose with \`<AbsoluteFill>\`; keep the component a pure function of the frame.
- The scene's width, height and fps are provided in the context — always derive positions from \`useVideoConfig()\`, not hardcoded pixels.
- Keep motion tasteful: ease in/out, staggered reveals, nothing flashing faster than 3 Hz.

## Audio rules
- If your item produces sound (\`<Audio>\`, \`<OffthreadVideo>\` with sound), import \`useTrackVolume\` from \`'../../audio'\` and apply it: \`<Audio src={...} volume={useTrackVolume(0.8)} />\`.
- That hook reads the audio mixer (the track's fader, mute and solo), so the studio can control your item's sound. Never hardcode a volume above 1.

## Process
- Explore the scene with list_files/read_file/search_files when helpful.
- Write clean, strongly typed TypeScript. No TODOs, no placeholder code.
- Always finish by calling typecheck_scene; fix every error you introduced.
- render_still at a meaningful frame to visually verify your work when useful.`;
