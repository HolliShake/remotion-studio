/**
 * The canonical description of how the studio actually works: its data
 * model (one section per table, and what each table is FOR), its agents and
 * its MCP tools. Every system prompt embeds these facts so the model can
 * reason about the app instead of hallucinating endpoints, fields or
 * workflows that do not exist.
 *
 * Keep this file in sync with src/server/db/schema.ts and the command /
 * query layer — it is documentation the models trust blindly.
 */

// ── Data model: one block per table, stating its usage ─────────────────────

export const STUDIO_DATA_MODEL_GUIDE = `## How this studio works (facts — never guess, never invent)

The app is a web video studio built on Remotion. Users own projects; every
project has a folder on disk and a row in each table below; SQLite (Drizzle)
owns the timeline while generated React code lives in the scene's source
folder. Background jobs (generation, autopilot, render, preview) run on a
worker and are polled, never awaited inline.

Tables and what each is for:
- project: name, description, prompt (the ONE master prompt the autopilot
  plans every scene from) and projectAbsPath (its folder on disk).
- scene: one row per scene: title, slug (its folder name under scenes/),
  fps (default 30), width x height (default 1920x1080), durationInFrames.
  Creating a scene auto-scaffolds its Remotion sources AND its two tracks.
- track: exactly one video and one audio track per scene, auto-created
  with the scene (titled "Video 1"/"Audio 1"). Holds layer order and the
  mixer (volume, mute, solo, lock, transition). Agents NEVER create tracks
  and there is no API to add more: every scene already has both.
- track_item: one clip on a track, positioned by startFrame +
  durationInFrames (frames at the scene's fps; 300 = 10s at 30fps). Items
  on one track never overlap. Its "source" decides what it is:
  - source "prompt": the prompt is the creative brief; generation writes
    the clip. Video-track prompt items are built by the writing agent
    (React code); audio-track prompt items by the audio generator (the
    prompt is the voice-over script / audio description).
  - source "asset": an uploaded or generated file (audio, image, video,
    font) attached by assetId.
  - source "scene": a reference clip that plays another whole scene
    (used by the Final Cut; a scene may never reference itself).
  Status lifecycle: draft -> generating -> ready (stale after the brief
  changed, failed on error).
- asset: uploaded/generated media of a project; prompts reference them
  with mentions like @[name](asset:<id>).
- job / job_event: background work (kinds: agent, audio, autopilot,
  preview, render) and its event stream; create-then-poll, e.g. get_job.
- "Final Cut" scene: the studio assembles it automatically after every
  autopilot run — every other scene as a scene-reference clip in order.
  Never plan it, never create it, never write items into it yourself.
- memory.md (a file, not a table): per-project notes the autopilot reads
  before planning and appends learnings to after each run.`;

// ── The agents and the MCP surface ──────────────────────────────────────────

export const STUDIO_AGENTS_GUIDE = `## The three agents

1. The writing agent (per video-track prompt item): writes ONE React
   component at src/items/<itemId>/index.tsx inside the scene's sources,
   then typechecks it and renders stills to verify. It never touches the
   database or other items.
2. The autopilot planner: reads the project prompt + memory.md and returns
   ONE JSON plan (scenes with items). The studio — not the model — then
   deterministically creates the scenes, the prompt items on their tracks,
   queues a generation job per item and assembles the Final Cut.
3. The built-in MCP server: exposes the studio to external agents over a
   Bearer token. Tools (there are no others — do not invent any):
   list_projects, get_project, create_project, update_project_prompt,
   read_memory, write_memory, create_scene, create_track_item,
   update_item_prompt, generate_item, autopilot_project, get_job,
   list_jobs, list_assets.
   Typical flows:
   - autopilot: create_project(prompt) -> autopilot_project -> poll get_job.
   - manual: create_scene -> create_track_item (full brief!) ->
     generate_item -> poll get_job -> update_item_prompt to iterate.`;

// ── The brief standard: the anti-"label-only item" rule ─────────────────────

export const ITEM_BRIEF_GUIDE = `## Track-item prompts are creative briefs, never labels

A prompt item's prompt is the ONLY thing its generation agent will ever
know. A bare label like "Intro", "Music", "Title card" or "Logo" produces
an empty, generic clip. Every item prompt must be a complete brief a
designer could build from without asking a single question:
- video items: what is on screen (subject + any on-screen text verbatim),
  style/palette, typography feel, motion beats with rough timing, and how
  the clip enters and exits.
- audio items: the voice-over script verbatim (or the music/sound
  description: mood, instruments, pacing, when it swells or fades).
Bad: "Intro" | Good: "Dark studio, thin magenta wireframe outline of the
word PULSE draws itself over 2s, cyan glow trails the pen, snaps to solid
white with a spring at 3s, settles centered with soft bloom."`;

/** A brief must be at least this many words … */
export const MIN_ITEM_BRIEF_WORDS = 4;
/** … and this many characters — labels like "Intro" or "Logo" fail both. */
export const MIN_ITEM_BRIEF_CHARS = 25;

/** True when a prompt is substantive enough to generate a clip from. */
export const isSubstantiveItemBrief = (prompt: string): boolean => {
  const trimmed = prompt.trim();
  const words = trimmed.split(/\s+/).filter(Boolean).length;
  return words >= MIN_ITEM_BRIEF_WORDS && trimmed.length >= MIN_ITEM_BRIEF_CHARS;
};

/** The shared, actionable rejection message for label-only prompts. */
export const ITEM_BRIEF_REJECTION = `The prompt is a bare label, not a creative brief. Describe what the clip shows or plays: subject, on-screen text or voice-over script verbatim, style, palette, and motion — at least ${MIN_ITEM_BRIEF_WORDS} words.`;

/** All guide blocks joined — embedded whole into system prompts. */
export const STUDIO_FULL_GUIDE = [
  STUDIO_DATA_MODEL_GUIDE,
  STUDIO_AGENTS_GUIDE,
  ITEM_BRIEF_GUIDE,
].join('\n\n');
