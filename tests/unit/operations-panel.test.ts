import { describe, expect, it } from 'vitest';
import {
  buildActivityEntries,
  type ActivityEntry,
  eventMatchesScope,
} from '@/modules/agent/ui/operations-panel';

const base = {
  jobId: 'job-1',
  jobKind: 'agent',
  sceneId: 'scene-1',
  itemId: 'item-1',
  occurredAt: '2026-12-27T00:00:00.000Z',
};

/** Picks the entry with `kind` (or throws), narrowed to its variant. */
const entryOf = <K extends ActivityEntry['kind']>(
  entries: ActivityEntry[],
  kind: K,
  index = 0,
): Extract<ActivityEntry, { kind: K }> => {
  const entry = entries.filter(
    (item): item is Extract<ActivityEntry, { kind: K }> => item.kind === kind,
  )[index];
  if (!entry) throw new Error(`expected a "${kind}" entry`);
  return entry;
};

describe('orchestrator activity display', () => {
  it('filters events by project, scene, track, and selected item', () => {
    const event = { ...base, type: 'agent-tool', tool: 'write_file' };
    expect(eventMatchesScope(event, 'project', '', new Set(), null)).toBe(true);
    expect(eventMatchesScope(event, 'scene', 'scene-1', new Set(), null)).toBe(true);
    expect(eventMatchesScope(event, 'scene', 'scene-other', new Set(), null)).toBe(false);
    expect(eventMatchesScope(event, 'track', 'scene-1', new Set(['item-1']), null)).toBe(true);
    expect(eventMatchesScope(event, 'track', 'scene-1', new Set(['item-other']), null)).toBe(false);
    expect(eventMatchesScope(event, 'item', 'scene-1', new Set(), 'item-1')).toBe(true);
    expect(eventMatchesScope(event, 'item', 'scene-1', new Set(), null)).toBe(false);
  });

  it('turns tool calls into human "editing file" actions with paths', () => {
    const entries = buildActivityEntries([
      { ...base, type: 'agent-tool', tool: 'write_file', path: 'src/items/x/index.tsx' },
      { ...base, type: 'agent-tool', tool: 'read_file', path: 'src/Root.tsx' },
      { ...base, type: 'agent-tool', tool: 'search_files', pattern: 'useCurrentFrame' },
      { ...base, type: 'agent-tool', tool: 'render_still' },
    ]);
    const actions = entries
      .map((entry) => (entry.kind === 'action' ? entry : null))
      .filter((entry): entry is Extract<ActivityEntry, { kind: 'action' }> => entry !== null);
    expect(actions.map((entry) => entry.verb)).toEqual([
      'Edited',
      'Read',
      'Searched',
      'Rendered a preview frame',
    ]);
    expect(actions[0]?.path).toBe('src/items/x/index.tsx');
  });

  it('parses legacy tool events that only kept stringified input', () => {
    const entries = buildActivityEntries([
      {
        ...base,
        type: 'agent-tool',
        tool: 'edit_file',
        input: '{"path":"src/items/x/index.tsx","find":"a","replace":"b"}',
      },
    ]);
    expect(entryOf(entries, 'action').path).toBe('src/items/x/index.tsx');
  });

  it('groups consecutive model messages into one thinking block that closes on the next action', () => {
    const entries = buildActivityEntries([
      { ...base, type: 'agent-message', message: 'Reading the brief.' },
      {
        ...base,
        type: 'agent-message',
        message: 'Now writing the component.',
        occurredAt: '2026-12-27T00:00:05.000Z',
      },
      {
        ...base,
        type: 'agent-tool',
        tool: 'write_file',
        path: 'index.tsx',
        occurredAt: '2026-12-27T00:00:12.000Z',
      },
      { ...base, type: 'status', status: 'succeeded', occurredAt: '2026-12-27T00:00:20.000Z' },
    ]);
    const thinking = entryOf(entries, 'thinking');
    expect(thinking.paragraphs).toEqual(['Reading the brief.', 'Now writing the component.']);
    expect(thinking.endAt).toBe(new Date('2026-12-27T00:00:12.000Z').getTime());
    expect(thinking.active).toBe(false);
  });

  it('keeps the latest thinking block live while its job runs — that drives the shimmer', () => {
    const entries = buildActivityEntries([
      { ...base, type: 'status', status: 'running' },
      { ...base, type: 'agent-message', message: 'Thinking out loud.' },
    ]);
    expect(entryOf(entries, 'thinking').active).toBe(true);
  });

  it('renders milestones for typechecks, repairs and failures', () => {
    const entries = buildActivityEntries([
      { ...base, type: 'repair-attempt', attempt: 2, max: 3 },
      {
        ...base,
        type: 'typecheck',
        ok: false,
        errors: [{ file: 'src/items/x/index.tsx', line: 4, message: 'Type X is missing' }],
      },
      { ...base, type: 'agent-error', error: 'boom' },
    ]);
    expect(entries.map((entry) => (entry.kind === 'milestone' ? entry.label : null))).toEqual([
      'Fixing previous errors · attempt 2 of 3',
      'Typecheck failed · 1 error(s)',
      'Model error: boom',
    ]);
    expect(entries.every((entry) => entry.kind === 'milestone' && entry.state === 'error')).toBe(
      true,
    );
  });

  it('labels jobs by kind and keeps the running job active', () => {
    const entries = buildActivityEntries([
      { ...base, type: 'status', status: 'running', runtime: 'copilot/gpt-5' },
      { ...base, type: 'status', status: 'succeeded' },
      {
        ...base,
        jobId: 'job-2',
        jobKind: 'render',
        type: 'render-start',
        message: 'Exporting 2 scenes.',
      },
    ]);
    const jobs = entries
      .map((entry, index) => (entry.kind === 'job' ? { entry, index } : null))
      .filter(
        (item): item is { entry: Extract<ActivityEntry, { kind: 'job' }>; index: number } =>
          item !== null,
      )
      .map(({ entry }) => entry);
    expect(jobs.map((job) => job.label)).toEqual(['Generating clip · copilot/gpt-5', 'Done']);
    expect(jobs[0]?.state).toBe('active');
    expect(jobs[1]?.state).toBe('ok');
    expect(entries.map((entry) => (entry.kind === 'milestone' ? entry.label : null))).toContain(
      'Exporting 2 scenes.',
    );
  });

  it('shows preview build phases and keeps only the latest consecutive module update', () => {
    const entries = buildActivityEntries([
      { ...base, jobKind: 'preview', type: 'build', message: 'Building the preview bundle.' },
      {
        ...base,
        jobKind: 'preview',
        type: 'build-progress',
        message: 'Bundling module 1: scenes/intro/src/timeline.generated.tsx',
      },
      {
        ...base,
        jobKind: 'preview',
        type: 'build-progress',
        message: 'Bundling module 8: node_modules/remotion/dist/index.js',
      },
      {
        ...base,
        jobKind: 'preview',
        type: 'build-complete',
        message: 'Preview bundle ready · Intro',
      },
    ]);

    const milestones = entries.filter(
      (entry): entry is Extract<ActivityEntry, { kind: 'milestone' }> => entry.kind === 'milestone',
    );
    expect(milestones.map(({ label }) => label)).toEqual([
      'Building the preview bundle.',
      'Bundling module 8: node_modules/remotion/dist/index.js',
      'Preview bundle ready · Intro',
    ]);
    expect(milestones.map(({ state }) => state)).toEqual(['active', 'active', 'ok']);
  });
});
