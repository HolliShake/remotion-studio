'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Clapperboard, Film, FolderPlus, LogOut, Loader2, Trash2 } from 'lucide-react';
import type { ProjectDTO } from '@/modules/projects/application/queries';
import { authClient } from '@/modules/auth/ui/auth-client';
import { api } from '@/shared/api-client';
import { Button } from '@/shared/ui/button';
import { Input, Label } from '@/shared/ui/input';
import { Card, CardContent, CardHeader, CardTitle, Badge } from '@/shared/ui/card';
import { Dialog, DialogFooter } from '@/shared/ui/dialog';

const newProjectSchema = z.object({
  name: z.string().min(1, 'Give the project a name.'),
  description: z.string().max(500).optional(),
  prompt: z.string().max(8000).optional(),
});
type NewProjectValues = z.infer<typeof newProjectSchema>;

export function ProjectsView({ userName, projects }: { userName: string; projects: ProjectDTO[] }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const queryClient = useQueryClient();

  return (
    <main className='mx-auto max-w-6xl p-8'>
      <header className='mb-8 flex items-center justify-between'>
        <div className='flex items-center gap-3'>
          <Clapperboard className='h-7 w-7 text-primary' />
          <div>
            <h1 className='text-2xl font-semibold tracking-tight'>Projects</h1>
            <p className='text-sm text-muted-foreground'>Signed in as {userName}</p>
          </div>
        </div>
        <div className='flex items-center gap-2'>
          <Button onClick={() => setOpen(true)}>
            <FolderPlus />
            New project
          </Button>
          <Button
            variant='ghost'
            size='icon'
            title='Sign out'
            aria-label='Sign out'
            onClick={async () => {
              await authClient.signOut();
              queryClient.clear();
              router.replace('/sign-in');
            }}
          >
            <LogOut />
          </Button>
        </div>
      </header>

      {projects.length === 0 ? (
        <div className='rounded-xl border border-dashed border-border p-16 text-center'>
          <Film className='mx-auto mb-4 h-10 w-10 text-muted-foreground' />
          <p className='text-lg font-medium'>No projects yet</p>
          <p className='mt-1 text-sm text-muted-foreground'>
            Create your first project to start building video scenes.
          </p>
          <Button className='mt-6' onClick={() => setOpen(true)}>
            <FolderPlus />
            New project
          </Button>
        </div>
      ) : (
        <div className='grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3'>
          {projects.map((project) => (
            <ProjectCard key={project.id} project={project} />
          ))}
        </div>
      )}

      <NewProjectDialog open={open} onClose={() => setOpen(false)} />
    </main>
  );
}

function ProjectCard({ project }: { project: ProjectDTO }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.delete(`/api/projects/${project.id}`),
    onSuccess: () => {
      toast.success('Project deleted.');
      void queryClient.invalidateQueries();
      router.refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <Card className='group relative transition-colors hover:border-primary/60'>
      <Link href={`/projects/${project.id}`} className='block'>
        <CardHeader>
          <div className='flex items-start justify-between gap-2'>
            <CardTitle className='text-base'>{project.name}</CardTitle>
            <Badge>
              {project.sceneCount} scene{project.sceneCount === 1 ? '' : 's'}
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          <p className='line-clamp-2 min-h-10 text-sm text-muted-foreground'>
            {project.description ?? 'No description.'}
          </p>
          <p className='mt-3 text-xs text-muted-foreground'>
            Updated {new Date(project.updatedAt).toLocaleDateString()}
          </p>
        </CardContent>
      </Link>
      <Button
        variant='ghost'
        size='icon'
        className='absolute right-2 top-2 opacity-0 transition-opacity group-hover:opacity-100'
        title='Delete project'
        aria-label='Delete project'
        disabled={remove.isPending}
        onClick={(event) => {
          event.preventDefault();
          if (window.confirm(`Delete "${project.name}" and all its files?`)) remove.mutate();
        }}
      >
        {remove.isPending ? <Loader2 className='animate-spin' /> : <Trash2 />}
      </Button>
    </Card>
  );
}

function NewProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<NewProjectValues>({ resolver: zodResolver(newProjectSchema) });

  const onSubmit = handleSubmit(async (values) => {
    const result = await api.post<{ project: { id: string } }>('/api/projects', {
      name: values.name,
      description: values.description || null,
      prompt: values.prompt || null,
    });
    toast.success('Project created.');
    reset();
    onClose();
    router.push(`/projects/${result.project.id}`);
  });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title='New project'
      description='A folder is created on the server for its scenes and assets.'
    >
      <form onSubmit={onSubmit} className='space-y-4' noValidate>
        <div className='space-y-1.5'>
          <Label htmlFor='project-name'>Name</Label>
          <Input id='project-name' placeholder='Product launch' {...register('name')} autoFocus />
          {errors.name ? <p className='text-xs text-destructive'>{errors.name.message}</p> : null}
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='project-description'>Description (optional)</Label>
          <Input id='project-description' placeholder='A 30s teaser' {...register('description')} />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='project-prompt'>Project prompt (optional)</Label>
          <textarea
            id='project-prompt'
            rows={3}
            className='w-full rounded-md border border-border bg-transparent px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring'
            placeholder='One agent can plan every scene from this prompt later — e.g. “A 60s product launch teaser, 4 scenes, neon palette, punchy voice-over.”'
            {...register('prompt')}
          />
        </div>
        <DialogFooter>
          <Button type='button' variant='outline' onClick={onClose}>
            Cancel
          </Button>
          <Button type='submit' disabled={isSubmitting}>
            {isSubmitting ? <Loader2 className='animate-spin' /> : null}
            Create project
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
