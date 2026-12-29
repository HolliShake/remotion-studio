import { describe, expect, it } from 'vitest';
import { assertRenderable, type PreflightScene } from '@/modules/render/application/preflight';

const scene = (id: string, items: PreflightScene['items'], width = 1920): PreflightScene => ({
  id,
  title: id,
  fps: 30,
  width,
  height: 1080,
  items,
});
const clip = (status: string, refSceneId: string | null = null) => ({
  id: `clip-${status}`,
  source: refSceneId ? 'scene' : 'prompt',
  status,
  prompt: 'A title card',
  refSceneId,
});

describe('render preflight', () => {
  it('blocks unfinished clips, including inside nested scenes', () => {
    const scenes = new Map([
      ['final', scene('final', [clip('ready', 'intro')])],
      ['intro', scene('intro', [clip('failed')])],
    ]);
    expect(() => assertRenderable(['final'], scenes, { allowDraft: false })).toThrow(/is failed/);
    expect(assertRenderable(['final'], scenes, { allowDraft: true })).toHaveLength(1);
  });

  it('rejects mixed formats even for drafts', () => {
    const scenes = new Map([
      ['a', scene('a', [])],
      ['b', scene('b', [], 1080)],
    ]);
    expect(() => assertRenderable(['a', 'b'], scenes, { allowDraft: true })).toThrow(/one size/);
  });
});
