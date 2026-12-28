'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Clapperboard, Film, GripVertical, Plus, Loader2, Trash2 } from 'lucide-react';
import { api } from '@/shared/api-client';
import { Button } from '@/shared/ui/button';
import { Input, Label } from '@/shared/ui/input';
import { Dialog, DialogFooter } from '@/shared/ui/dialog';
import { cn } from '@/shared/utils';
import type { SceneDTO } from '@/modules/scenes/application/queries';
import { useTimelineStore } from '@/modules/timeline/ui/timeline-store';

/** The frame rates offered for new scenes (60+ supported for final renders). */
export const SCENE_FPS_OPTIONS = [24, 30, 60, 90, 120] as const;

/** Payload dragged from a scene card onto a timeline track. */
export type SceneDragPayload = {
  sceneId: string;
  title: string;
  durationSeconds: number;
};

export const SCENE_DRAG_MIME = 'application/x-studio-scene';

export function ScenesPanel({ scenes, projectId }: { scenes: SceneDTO[]; projectId: string }) {
  const queryClient = useQueryClient();
  const activeSceneId = useTimelineStore((s) => s.activeSceneId);
  const setActiveScene = useTimelineStore((s) => s.setActiveScene);
  const setDraggedScene = useTimelineStore((s) => s.setDraggedScene);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [fps, setFps] = useState<number>(30);
  const [busy, setBusy] = useState(false);

  const create = useMutation({
    mutationFn: () =>
      api.post<{ scene: SceneDTO }>(`/api/projects/${projectId}/scenes`, { title, fps }),
    onSuccess: (result) => {
      toast.success(`Scene "${result.scene.title}" created.`);
      setOpen(false);
      setTitle('');
      queryClient.setQueryData<{ scenes: SceneDTO[] }>(['scenes', projectId], (current) => ({
        scenes: [
          ...(current?.scenes ?? scenes).filter((scene) => scene.id !== result.scene.id),
          result.scene,
        ],
      }));
      setActiveScene(result.scene.id);
      void queryClient.invalidateQueries({ queryKey: ['scenes', projectId] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const remove = useMutation({
    mutationFn: (sceneId: string) => api.delete(`/api/scenes/${sceneId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['scenes', projectId] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <div className='flex h-full flex-col'>
      <div className='flex items-center justify-between px-3 py-2'>
        <span className='text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
          Scenes
        </span>
        <Button
          variant='ghost'
          size='icon'
          title='New scene'
          aria-label='New scene'
          onClick={() => setOpen(true)}
        >
          <Plus />
        </Button>
      </div>
      <div className='min-h-0 flex-1 overflow-y-auto px-2 pb-2'>
        {scenes.length === 0 ? (
          <div className='space-y-3 px-2 py-2'>
            <p className='text-xs text-muted-foreground'>
              Start with an empty scene, no prompt needed.
            </p>
            <Button size='sm' variant='outline' onClick={() => setOpen(true)}>
              <Plus /> Create scene
            </Button>
          </div>
        ) : (
          <ul className='space-y-1'>
            {scenes.map((scene) => (
              <li key={scene.id} className='group relative'>
                <button
                  className={cn(
                    'flex w-full cursor-grab items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm transition-colors active:cursor-grabbing',
                    activeSceneId === scene.id
                      ? 'border-primary/60 bg-primary/10 text-foreground'
                      : 'border-transparent hover:bg-accent/60',
                  )}
                  draggable
                  onDragStart={(event) => {
                    const payload: SceneDragPayload = {
                      sceneId: scene.id,
                      title: scene.title,
                      durationSeconds: scene.durationInFrames / scene.fps,
                    };
                    event.dataTransfer.setData(SCENE_DRAG_MIME, JSON.stringify(payload));
                    event.dataTransfer.setData('text/plain', scene.title);
                    event.dataTransfer.effectAllowed = 'copy';
                    // The timeline reads the payload through the store while
                    // the drag is in flight (dataTransfer is drop-only).
                    setDraggedScene(payload);
                  }}
                  onDragEnd={() => setDraggedScene(null)}
                  onClick={() => setActiveScene(scene.id)}
                  title='Click to open — drag onto a track to remix it'
                >
                  <GripVertical className='h-3.5 w-3.5 shrink-0 text-muted-foreground/60' />
                  <Film className='h-4 w-4 shrink-0 text-muted-foreground' />
                  <span className='min-w-0 flex-1 truncate'>{scene.title}</span>
                  <span className='text-[10px] text-muted-foreground'>
                    {(scene.durationInFrames / scene.fps).toFixed(1)}s
                  </span>
                </button>
                <button
                  className='absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-accent group-hover:opacity-100'
                  title='Delete scene'
                  aria-label='Delete scene'
                  onClick={() => {
                    if (window.confirm(`Delete scene "${scene.title}"?`)) {
                      remove.mutate(scene.id);
                    }
                  }}
                >
                  <Trash2 className='h-3.5 w-3.5' />
                </button>
              </li>
            ))}
          </ul>
        )}
        {scenes.length > 1 ? (
          <p className='mt-3 rounded-md border border-dashed border-border/70 px-2 py-2 text-[10px] leading-relaxed text-muted-foreground'>
            Drag a scene onto a timeline track to remix it as a clip inside another scene.
          </p>
        ) : null}
      </div>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title='New scene'
        description='Create an empty scene to edit manually. No prompt or AI generation is required.'
      >
        <form
          className='space-y-4'
          onSubmit={async (event) => {
            event.preventDefault();
            if (!title.trim()) return;
            setBusy(true);
            create.mutate(undefined, { onSettled: () => setBusy(false) });
          }}
        >
          <div className='space-y-1.5'>
            <Label htmlFor='scene-title'>Title</Label>
            <Input
              id='scene-title'
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder='Cold open'
              autoFocus
            />
          </div>
          <div className='space-y-1.5'>
            <Label htmlFor='scene-fps'>Frame rate</Label>
            <select
              id='scene-fps'
              value={fps}
              onChange={(event) => setFps(Number(event.target.value))}
              className='h-9 w-full rounded-md border border-border bg-transparent px-3 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring'
            >
              {SCENE_FPS_OPTIONS.map((value) => (
                <option key={value} value={value}>
                  {value} fps{value >= 60 ? ' (high frame rate)' : ''}
                </option>
              ))}
            </select>
            <p className='text-[11px] text-muted-foreground'>
              Used for preview and final rendering. Change it any time from the timeline header.
            </p>
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type='submit' disabled={busy || !title.trim()}>
              {busy ? <Loader2 className='animate-spin' /> : <Clapperboard />}
              Create scene
            </Button>
          </DialogFooter>
        </form>
      </Dialog>
    </div>
  );
}
