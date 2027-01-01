import { describe, expect, it } from 'vitest';
import { describeOperationalEvent, eventMatchesScope } from '@/modules/agent/ui/operations-panel';

const event = {
  type: 'agent-tool',
  jobId: 'job-1',
  jobKind: 'agent',
  sceneId: 'scene-1',
  itemId: 'item-1',
  occurredAt: '2026-12-27T00:00:00.000Z',
  tool: 'write_file',
};

describe('orchestrator activity display', () => {
  it('filters events by project, scene, track, and selected item', () => {
    expect(eventMatchesScope(event, 'project', '', new Set(), null)).toBe(true);
    expect(eventMatchesScope(event, 'scene', 'scene-1', new Set(), null)).toBe(true);
    expect(eventMatchesScope(event, 'scene', 'scene-other', new Set(), null)).toBe(false);
    expect(eventMatchesScope(event, 'track', 'scene-1', new Set(['item-1']), null)).toBe(true);
    expect(eventMatchesScope(event, 'track', 'scene-1', new Set(['item-other']), null)).toBe(false);
    expect(eventMatchesScope(event, 'item', 'scene-1', new Set(), 'item-1')).toBe(true);
    expect(eventMatchesScope(event, 'item', 'scene-1', new Set(), null)).toBe(false);
  });

  it('shows operational details while keeping free-form model messages hidden', () => {
    expect(describeOperationalEvent(event)).toBe('Tool: write_file');
    expect(
      describeOperationalEvent({ ...event, type: 'agent-message', message: 'private thoughts' }),
    ).toBeNull();
  });
});
