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
    prompt is the exact spoken narration text).
  - source "asset": an uploaded or generated file (audio, image, video,
    font) attached by assetId.
  - source "scene": a reference clip that plays another whole scene
    (used by the Final Cut; a scene may never reference itself).
  Status lifecycle: draft -> generating -> ready (stale after the brief
  changed, failed on error).
- asset: uploaded/generated media of a project; prompts reference them
  with mentions like @[name](asset:<id>).
- job / job_event: background work (kinds: agent, audio, autopilot,
  preview, render, still) and its event stream; create-then-poll, e.g. get_job.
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
   queues a generation job per item and assembles the Final Cut. Audio items
   are narration only and are planned only when TTS is available.
3. The built-in MCP server: exposes the studio to external agents over a
   Bearer token. Tools (there are no others — do not invent any):
   list_projects, get_project, create_project, update_project,
   update_project_prompt (the older prompt-only name), delete_project,
   read_memory, write_memory,
   create_scene, get_scene, update_scene, delete_scene, list_scene_files,
   read_scene_file,
   create_track_item (prompt, asset or scene-reference clip), update_item,
   update_item_prompt, update_item_effects, update_item_settings,
   delete_item, update_track, list_effects,
   upload_asset, list_assets, delete_asset,
   write_item_code, render_still, get_still,
   audio_status, generate_audio, generate_item, autopilot_project, assemble_final_cut,
   get_job, wait_for_job, list_jobs, cancel_job, recover_jobs,
   render_scene, render_project, get_render, download_render.
   Typical flows:
   - autopilot: create_project(prompt) -> autopilot_project -> wait_for_job.
   - manual with the writing agent: create_scene -> create_track_item (full
     brief!) -> generate_item -> wait_for_job -> update_item_prompt to iterate.
   - voice-over: audio_status -> generate_audio (exact spoken words only) ->
     wait_for_job. The configured TTS provider does not generate music or
     sound effects.
   - manual, authored by the MCP client (no model key needed): create_scene ->
     create_track_item (full brief) -> write_item_code (the component) ->
     wait_for_job (typecheck + still) -> render_still + get_still to look at it.
   - whole video: assemble_final_cut -> upload_asset + create_track_item
     (source "asset") on the Final Cut's audio track -> render_project ->
     wait_for_job -> get_render / download_render.
   The MCP client is itself a writing agent: when it authors code with
   write_item_code it follows the same file contract and design/motion craft
   rules as the built-in writing agent, and the studio verifies its work the
   same way (typecheck, still render, compile, commit).`;

// ── The brief standard: the anti-"label-only item" rule ─────────────────────

export const ITEM_BRIEF_GUIDE = `## Track-item prompts

A video prompt is the ONLY thing its generation agent will ever know. A
bare label like "Intro", "Title card" or "Logo" produces an empty, generic
clip. Every video prompt must be a complete brief a designer could build
from without asking a single question:
- video items: what is on screen (subject + any on-screen text verbatim),
  style/palette, typography feel, motion beats with rough timing, and how
  the clip enters and exits.
- audio items: exact narration text only. TTS speaks the prompt verbatim;
  it does not create music or sound effects, so never include directions or
  metadata in an audio prompt. A short script is valid as-is.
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
export const ITEM_BRIEF_REJECTION = `The prompt is a bare label, not a creative brief. Describe what the video shows: subject, on-screen text, style, palette, and motion — at least ${MIN_ITEM_BRIEF_WORDS} words.`;

/** All guide blocks joined — embedded whole into system prompts. */
export const STUDIO_FULL_GUIDE = [
  STUDIO_DATA_MODEL_GUIDE,
  STUDIO_AGENTS_GUIDE,
  ITEM_BRIEF_GUIDE,
].join('\n\n');
