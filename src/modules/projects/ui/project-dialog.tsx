'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Loader2, NotebookPen, Rocket, Save } from 'lucide-react';
import { api } from '@/shared/api-client';
import { Button } from '@/shared/ui/button';
import { Dialog } from '@/shared/ui/dialog';
import { Label } from '@/shared/ui/input';

type ProjectPromptDTO = { prompt: string | null };

/**
 * The project-level prompt: one agent plans every scene from it and keeps
 * its learnings in memory.md. Both are editable here; "Auto-generate" runs
 * the planning job.
 */
export function ProjectDialog({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  // Drafts override the server value only after the user edits.
  const [promptDraft, setPromptDraft] = useState<string | null>(null);
  const [memoryDraft, setMemoryDraft] = useState<string | null>(null);

  const { data: project } = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => api.get<{ project: ProjectPromptDTO }>(`/api/projects/${projectId}`),
    enabled: open,
  });

  const { data: memoryFile, isLoading: memoryLoading } = useQuery({
    queryKey: ['project', projectId, 'memory'],
    queryFn: () => api.get<{ content: string | null }>(`/api/projects/${projectId}/memory`),
    enabled: open,
  });

  const prompt = promptDraft ?? project?.project.prompt ?? '';
  const memory = memoryDraft ?? memoryFile?.content ?? '';

  const savePrompt = useMutation({
    mutationFn: () => api.patch(`/api/projects/${projectId}`, { prompt: prompt.trim() || null }),
    onSuccess: () => {
      toast.success('Project prompt saved.');
      setPromptDraft(null);
      void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const saveMemory = useMutation({
    mutationFn: () => api.put(`/api/projects/${projectId}/memory`, { content: memory }),
    onSuccess: () => {
      toast.success('memory.md saved.');
      setMemoryDraft(null);
      void queryClient.invalidateQueries({ queryKey: ['project', projectId, 'memory'] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const autopilot = useMutation({
    mutationFn: () => api.post<{ jobId: string }>(`/api/projects/${projectId}/autopilot`),
    onSuccess: ({ jobId }) => {
      toast.success(
        `Autopilot queued (job ${jobId.slice(0, 8)}…). Scenes appear as the agent plans.`,
      );
      void queryClient.invalidateQueries({ queryKey: ['scenes', projectId] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <>
      <Button
        variant='ghost'
        size='icon'
        title='Project prompt, memory.md and auto-generation'
        onClick={() => setOpen(true)}
      >
        <NotebookPen className='h-4 w-4' />
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title='Project prompt'
        description='One agent plans every scene from this prompt; its memory lives in memory.md.'
        className='max-w-xl'
      >
        <div className='space-y-4'>
          <div className='space-y-1.5'>
            <Label htmlFor='project-prompt'>Prompt</Label>
            <textarea
              id='project-prompt'
              rows={4}
              className='w-full rounded-md border border-border bg-transparent px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring'
              placeholder='e.g. A 60s launch teaser: 4 scenes, neon palette, bold typography, rising music, punchy voice-over.'
              value={prompt}
              onChange={(event) => setPromptDraft(event.target.value)}
            />
            <div className='flex items-center justify-between'>
              <p className='text-[11px] text-muted-foreground'>{prompt.length} / 8000</p>
              <Button
                variant='outline'
                size='sm'
                disabled={savePrompt.isPending || prompt.length > 8000}
                onClick={() => savePrompt.mutate()}
              >
                {savePrompt.isPending ? (
                  <Loader2 className='animate-spin' />
                ) : (
                  <Save className='h-4 w-4' />
                )}
                Save prompt
              </Button>
            </div>
          </div>

          <Button
            className='w-full'
            disabled={autopilot.isPending || !prompt.trim()}
            title={!prompt.trim() ? 'Save a prompt first' : 'Plan and generate every scene'}
            onClick={() => {
              if (prompt.trim() && project?.project.prompt !== prompt.trim()) {
                savePrompt.mutate();
                window.setTimeout(() => autopilot.mutate(), 600);
              } else {
                autopilot.mutate();
              }
            }}
          >
            {autopilot.isPending ? (
              <Loader2 className='animate-spin' />
            ) : (
              <Rocket className='h-4 w-4' />
            )}
            Auto-generate all scenes
          </Button>
          <p className='text-[11px] leading-relaxed text-muted-foreground'>
            The planning agent reads the prompt and memory.md, creates every scene with its track
            items, queues their generation jobs and appends what it learned to memory.md.
          </p>

          <div className='space-y-1.5'>
            <div className='flex items-center justify-between'>
              <Label htmlFor='project-memory'>memory.md</Label>
              <Button
                variant='outline'
                size='sm'
                disabled={saveMemory.isPending}
                onClick={() => saveMemory.mutate()}
              >
                {saveMemory.isPending ? (
                  <Loader2 className='animate-spin' />
                ) : (
                  <Save className='h-4 w-4' />
                )}
                Save memory
              </Button>
            </div>
            {memoryLoading ? (
              <div className='flex h-20 items-center justify-center rounded-md border border-border'>
                <Loader2 className='animate-spin text-muted-foreground' />
              </div>
            ) : (
              <textarea
                id='project-memory'
                rows={6}
                className='w-full rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring'
                placeholder='# Project memory'
                value={memory}
                onChange={(event) => setMemoryDraft(event.target.value)}
              />
            )}
          </div>
        </div>
      </Dialog>
    </>
  );
}
