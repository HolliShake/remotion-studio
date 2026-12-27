import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StudioShell } from '@/app/projects/[projectId]/studio-shell';
import type { SceneDTO } from '@/modules/scenes/application/queries';

const state = vi.hoisted(() => ({ activeSceneId: null as string | null }));

vi.mock('@/modules/timeline/ui/timeline-store', () => ({
  useTimelineStore: (selector: (value: unknown) => unknown) =>
    selector({ activeSceneId: state.activeSceneId, setActiveScene: () => undefined }),
}));
vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  Panel: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  Separator: () => null,
}));
vi.mock('@/modules/assets/ui/assets-panel', () => ({ AssetsPanel: () => null }));
vi.mock('@/modules/render/ui/preview-panel', () => ({ PreviewPanel: () => null }));
vi.mock('@/modules/agent/ui/prompt-panel', () => ({ PromptPanel: () => null }));
vi.mock('@/modules/timeline/ui/timeline-panel', () => ({ TimelinePanel: () => null }));
vi.mock('@/modules/ai-settings/ui/ai-settings', () => ({ AiSettings: () => null }));
vi.mock('@/modules/projects/ui/project-dialog', () => ({ ProjectDialog: () => null }));

const scene: SceneDTO = {
  id: 'scene-1',
  projectId: 'project-1',
  title: 'Manual scene',
  description: null,
  slug: 'manual-scene',
  position: 0,
  fps: 30,
  width: 1920,
  height: 1080,
  durationInFrames: 300,
};

const renderStudio = (queryClient: QueryClient) =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(StudioShell, {
        project: { id: 'project-1', name: 'Blank project' },
        scenes: [],
        previewOrigin: '',
        appOrigin: 'http://localhost:3000',
        previewToken: '',
      }),
    ),
  );

describe('manual scene creation', () => {
  beforeEach(() => {
    state.activeSceneId = null;
  });

  it('shows scene creation when the project starts empty', () => {
    const html = renderStudio(new QueryClient());
    expect(html).toContain('Create scene');
    expect(html).toContain('no prompt needed');
    expect(html).toContain('No prompt or AI generation is required');
  });

  it('uses the updated scene query rather than the initial server snapshot', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['scenes', 'project-1'], { scenes: [scene] });
    state.activeSceneId = scene.id;
    const html = renderStudio(queryClient);
    expect(html).toContain('Manual scene');
    expect(html).not.toContain('No scene selected');
  });
});
