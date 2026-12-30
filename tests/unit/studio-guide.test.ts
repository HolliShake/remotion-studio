import { describe, expect, it } from 'vitest';
import { AGENT_SYSTEM_PROMPT } from '@/modules/agent/domain/agent';
import { parsePlan } from '@/modules/autopilot/application/autopilot';
import {
  isSubstantiveItemBrief,
  ITEM_BRIEF_REJECTION,
  STUDIO_AGENTS_GUIDE,
  STUDIO_DATA_MODEL_GUIDE,
  STUDIO_FULL_GUIDE,
} from '@/shared/studio-guide';

describe('the studio guide: shared app knowledge for every system prompt', () => {
  it('describes every table and its usage', () => {
    for (const table of [
      'project',
      'scene',
      'track',
      'track_item',
      'asset',
      'job',
      'memory.md',
      'Final Cut',
    ]) {
      expect(STUDIO_DATA_MODEL_GUIDE).toContain(table);
    }
    // The facts that stop hallucinations are stated explicitly.
    expect(STUDIO_DATA_MODEL_GUIDE).toContain('Agents NEVER create tracks');
    expect(STUDIO_DATA_MODEL_GUIDE).toContain('never overlap');
    expect(STUDIO_DATA_MODEL_GUIDE).toContain('Never plan it, never create it');
  });

  it('lists the exact MCP tool surface and the agents', () => {
    for (const toolName of [
      'list_projects',
      'get_project',
      'create_project',
      'update_project_prompt',
      'update_project',
      'delete_project',
      'get_scene',
      'update_scene',
      'delete_scene',
      'list_scene_files',
      'read_scene_file',
      'update_item',
      'update_item_effects',
      'update_item_settings',
      'delete_item',
      'update_track',
      'list_effects',
      'upload_asset',
      'delete_asset',
      'write_item_code',
      'render_still',
      'get_still',
      'assemble_final_cut',
      'wait_for_job',
      'cancel_job',
      'recover_jobs',
      'render_scene',
      'render_project',
      'get_render',
      'download_render',
      'read_memory',
      'write_memory',
      'create_scene',
      'create_track_item',
      'update_item_prompt',
      'audio_status',
      'generate_audio',
      'generate_item',
      'autopilot_project',
      'get_job',
      'list_jobs',
      'list_assets',
    ]) {
      expect(STUDIO_AGENTS_GUIDE).toContain(toolName);
    }
    expect(STUDIO_AGENTS_GUIDE).toContain('do not invent any');
  });

  it('accepts real briefs and rejects bare labels', () => {
    expect(isSubstantiveItemBrief('Intro')).toBe(false);
    expect(isSubstantiveItemBrief('Music')).toBe(false);
    expect(isSubstantiveItemBrief('Title card')).toBe(false);
    expect(
      isSubstantiveItemBrief(
        'Neon logo reveal: PULSE draws itself in magenta, cyan trails, spring snap, soft bloom.',
      ),
    ).toBe(true);
    expect(ITEM_BRIEF_REJECTION).toContain('bare label');
    expect(ITEM_BRIEF_REJECTION).toContain('at least');
  });

  it('flows into every agent-facing prompt', () => {
    // The writing agent knows the data model behind its clip.
    expect(AGENT_SYSTEM_PROMPT).toContain('track_item');
    expect(AGENT_SYSTEM_PROMPT).toContain('Final Cut');
    expect(AGENT_SYSTEM_PROMPT).toContain('creative brief, never just a label');
    // The full guide (data model + agents/MCP + brief standard) is one block.
    expect(STUDIO_FULL_GUIDE).toContain(STUDIO_DATA_MODEL_GUIDE);
    expect(STUDIO_FULL_GUIDE).toContain(STUDIO_AGENTS_GUIDE);
    expect(STUDIO_FULL_GUIDE).toContain('exact narration text only');
  });

  it('keeps the plan validator and the guide in lockstep', () => {
    expect(() =>
      parsePlan(
        JSON.stringify({
          scenes: [
            {
              title: 'S',
              durationInFrames: 150,
              items: [{ trackType: 'video', prompt: 'Logo', startFrame: 0, durationInFrames: 150 }],
            },
          ],
        }),
      ),
    ).toThrow(/bare label/);
  });
});
