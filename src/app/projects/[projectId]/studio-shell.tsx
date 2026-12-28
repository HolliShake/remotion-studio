'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { Activity, ArrowLeft } from 'lucide-react';
import { useTimelineStore } from '@/modules/timeline/ui/timeline-store';
import { ScenesPanel } from '@/modules/scenes/ui/scenes-panel';
import { AssetsPanel } from '@/modules/assets/ui/assets-panel';
import { PreviewPanel } from '@/modules/render/ui/preview-panel';
import { PromptPanel } from '@/modules/agent/ui/prompt-panel';
import { OperationsPanel } from '@/modules/agent/ui/operations-panel';
import { TimelinePanel } from '@/modules/timeline/ui/timeline-panel';
import { AiSettings } from '@/modules/ai-settings/ui/ai-settings';
import { ProjectDialog } from '@/modules/projects/ui/project-dialog';
import { useProjectSync } from '@/modules/projects/ui/use-project-sync';
import { api } from '@/shared/api-client';
import { Button } from '@/shared/ui/button';
import type { SceneDTO } from '@/modules/scenes/application/queries';

export interface StudioProps {
  project: { id: string; name: string };
  scenes: SceneDTO[];
  previewOrigin: string;
  appOrigin: string;
  previewToken: string;
}

/**
 * The studio layout: scenes and assets on the left, preview or code in the
 * center, the selected item's prompt on the right and the timeline below.
 */
export function StudioShell({
  project,
  scenes: initialScenes,
  previewOrigin,
  appOrigin,
  previewToken,
}: StudioProps) {
  const [operationsOpen, setOperationsOpen] = useState(false);
  const activeSceneId = useTimelineStore((s) => s.activeSceneId);
  const setActiveScene = useTimelineStore((s) => s.setActiveScene);
  // Background jobs (generation, Autopilot, audio, builds) refresh the UI by
  // themselves through the project event stream — no manual reload needed.
  useProjectSync(project.id);
  const { data } = useQuery({
    queryKey: ['scenes', project.id],
    queryFn: () => api.get<{ scenes: SceneDTO[] }>(`/api/projects/${project.id}/scenes`),
    initialData: { scenes: initialScenes },
  });
  const scenes = data.scenes;

  useEffect(() => {
    // Select a scene when opening a project or after the selected scene is removed.
    if (!scenes.some((scene) => scene.id === activeSceneId)) {
      const nextSceneId = scenes[0]?.id ?? null;
      if (nextSceneId !== activeSceneId) setActiveScene(nextSceneId);
    }
  }, [activeSceneId, scenes, setActiveScene]);

  const activeScene = scenes.find((scene) => scene.id === activeSceneId) ?? null;

  return (
    <div className='flex h-screen flex-col overflow-hidden'>
      <header className='flex items-center justify-between border-b border-border px-4 py-2'>
        <div className='flex items-center gap-3'>
          <Link
            href='/projects'
            className='rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
            title='Back to projects'
          >
            <ArrowLeft className='h-4 w-4' />
          </Link>
          <div>
            <h1 className='text-sm font-semibold leading-tight'>{project.name}</h1>
            <p className='text-[11px] text-muted-foreground'>
              {activeScene ? `${activeScene.title} · ${activeScene.fps} fps` : 'No scene'}
            </p>
          </div>
        </div>
        <div className='flex items-center gap-1'>
          <Button
            variant={operationsOpen ? 'secondary' : 'ghost'}
            size='sm'
            title='View live project, scene, track, and item activity'
            onClick={() => setOperationsOpen((open) => !open)}
          >
            <Activity /> Activity
          </Button>
          <ProjectDialog projectId={project.id} />
          <AiSettings />
        </div>
      </header>

      {operationsOpen ? (
        <OperationsPanel
          projectId={project.id}
          sceneId={activeScene?.id ?? null}
          onClose={() => setOperationsOpen(false)}
        />
      ) : null}

      {activeScene ? (
        <Group orientation='vertical' className='min-h-0 flex-1'>
          <Panel defaultSize='64%' minSize={30}>
            <Group orientation='horizontal'>
              <Panel defaultSize='17%' minSize={12} className='min-w-48 border-r border-border'>
                <div className='flex h-full flex-col'>
                  <div className='min-h-0 flex-1'>
                    <ScenesPanel scenes={scenes} projectId={project.id} />
                  </div>
                  <div className='h-1/2 min-h-0 border-t border-border'>
                    <AssetsPanel projectId={project.id} />
                  </div>
                </div>
              </Panel>
              <Separator className='w-1 bg-transparent transition-colors hover:bg-primary/40' />
              <Panel defaultSize='58%' minSize={30}>
                <PreviewPanel
                  sceneId={activeScene.id}
                  projectId={project.id}
                  previewOrigin={previewOrigin}
                  appOrigin={appOrigin}
                  previewToken={previewToken}
                />
              </Panel>
              <Separator className='w-1 bg-transparent transition-colors hover:bg-primary/40' />
              <Panel defaultSize='25%' minSize={18} className='min-w-64 border-l border-border'>
                <PromptPanel sceneId={activeScene.id} projectId={project.id} />
              </Panel>
            </Group>
          </Panel>
          <Separator className='h-1 bg-transparent transition-colors hover:bg-primary/40' />
          <Panel defaultSize='36%' minSize={12} className='min-h-32 border-t border-border'>
            <TimelinePanel sceneId={activeScene.id} fps={activeScene.fps} />
          </Panel>
        </Group>
      ) : (
        <div className='flex min-h-0 flex-1'>
          <aside className='w-60 shrink-0 border-r border-border'>
            <ScenesPanel scenes={scenes} projectId={project.id} />
          </aside>
          <div className='flex flex-1 items-center justify-center p-8 text-center'>
            <div>
              <p className='text-lg font-medium'>No scene selected</p>
              <p className='mt-1 text-sm text-muted-foreground'>
                Create a scene in the Scenes panel. No prompt or AI generation is required.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
