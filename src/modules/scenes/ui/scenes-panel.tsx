'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Clapperboard, Film, Plus, Loader2, Trash2 } from 'lucide-react';
import { api } from '@/shared/api-client';
import { Button } from '@/shared/ui/button';
import { Input, Label } from '@/shared/ui/input';
import { Dialog, DialogFooter } from '@/shared/ui/dialog';
import { cn } from '@/shared/utils';
import type { SceneDTO } from '@/modules/scenes/application/queries';
import { useTimelineStore } from '@/modules/timeline/ui/timeline-store';

export function ScenesPanel({ scenes, projectId }: { scenes: SceneDTO[]; projectId: string }) {
  const queryClient = useQueryClient();
  const activeSceneId = useTimelineStore((s) => s.activeSceneId);
  const setActiveScene = useTimelineStore((s) => s.setActiveScene);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);

  const create = useMutation({
    mutationFn: () => api.post<{ scene: SceneDTO }>(`/api/projects/${projectId}/scenes`, { title }),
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
                    'flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm transition-colors',
                    activeSceneId === scene.id
                      ? 'border-primary/60 bg-primary/10 text-foreground'
                      : 'border-transparent hover:bg-accent/60',
                  )}
                  onClick={() => setActiveScene(scene.id)}
                >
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
