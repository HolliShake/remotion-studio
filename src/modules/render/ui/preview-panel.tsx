'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Code2, Download, Eye, FileCode2, Loader2, RefreshCw, Clapperboard } from 'lucide-react';
import { api } from '@/shared/api-client';
import { Button } from '@/shared/ui/button';
import { cn } from '@/shared/utils';
import { useTimelineStore } from '@/modules/timeline/ui/timeline-store';
import { CodeViewer } from './code-viewer';

type Tab = 'preview' | 'code';

/**
 * A sandboxed cross-origin preview needs its path-scoped auth cookie on
 * subresource requests. Keep same-origin previews opaque to avoid weakening
 * the sandbox when the preview is served through the app's own origin.
 */
export const previewSandboxForOrigins = (previewOrigin: string, appOrigin: string): string => {
  const previewIsCrossOrigin =
    previewOrigin.length > 0 &&
    new URL(previewOrigin, appOrigin).origin !== new URL(appOrigin).origin;
  return previewIsCrossOrigin
    ? 'allow-scripts allow-pointer-lock allow-same-origin'
    : 'allow-scripts allow-pointer-lock';
};

/** Streams a finished render through the authenticated API route. */
const downloadFile = (jobId: string): void => {
  const anchor = document.createElement('a');
  anchor.href = `/api/jobs/${jobId}/download`;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
};

export function PreviewPanel({
  sceneId,
  projectId,
  previewOrigin,
  appOrigin,
  previewToken,
}: {
  sceneId: string;
  projectId: string;
  previewOrigin: string;
  appOrigin: string;
  previewToken: string;
}) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>('preview');
  const [iframeKey, setIframeKey] = useState(0);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const setPlayhead = useTimelineStore((s) => s.setPlayhead);

  const { data: sceneData } = useQuery({
    queryKey: ['scene', sceneId],
    queryFn: () =>
      api.get<{
        scene: {
          id: string;
          width: number;
          height: number;
          fps: number;
          durationInFrames: number;
          title: string;
        };
      }>(`/api/scenes/${sceneId}`),
  });

  // The sandboxed iframe reports its frame; the timeline playhead follows.
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as { type?: string; frame?: number } | null;
      if (data?.type === 'player:state' && typeof data.frame === 'number') {
        setPlayhead(data.frame);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [setPlayhead]);

  // Timeline clicks request a seek through a custom event.
  useEffect(() => {
    const onSeek = (event: Event): void => {
      const frame = (event as CustomEvent<number>).detail;
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'player:cmd', cmd: 'seek', frame },
        '*',
      );
    };
    window.addEventListener('studio:seek', onSeek);
    return () => window.removeEventListener('studio:seek', onSeek);
  }, []);

  // A background preview build (this scene or the whole project) finished:
  // reload the iframe so the player shows the new bundle without a manual
  // rebuild or a page refresh.
  useEffect(() => {
    const onPreviewBuilt = (event: Event): void => {
      const builtSceneId = (event as CustomEvent<string>).detail;
      if (!builtSceneId || builtSceneId === sceneId) setIframeKey((key) => key + 1);
    };
    window.addEventListener('studio:preview-built', onPreviewBuilt);
    return () => window.removeEventListener('studio:preview-built', onPreviewBuilt);
  }, [sceneId]);

  // The audio mixer's master strip drives the preview player's volume.
  useEffect(() => {
    const onMasterAudio = (event: Event): void => {
      const detail = (event as CustomEvent<{ volume: number; muted: boolean }>).detail;
      iframeRef.current?.contentWindow?.postMessage(
        detail.muted ? { type: 'player:cmd', cmd: 'mute' } : { type: 'player:cmd', cmd: 'unmute' },
        '*',
      );
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'player:cmd', cmd: 'set-volume', volume: detail.volume },
        '*',
      );
    };
    window.addEventListener('studio:master-audio', onMasterAudio);
    return () => window.removeEventListener('studio:master-audio', onMasterAudio);
  }, []);

  const rebuild = useMutation({
    mutationFn: async () => {
      const { jobId } = await api.post<{ jobId: string }>(`/api/scenes/${sceneId}/preview`);
      // Poll until the preview job finishes, then reload the iframe.
      for (let i = 0; i < 150; i++) {
        await new Promise((resolve) => setTimeout(resolve, 800));
        const { job } = await api.get<{ job: { status: string } }>(`/api/jobs/${jobId}`);
        if (job.status === 'succeeded') return;
        if (job.status === 'failed' || job.status === 'cancelled') {
          throw new Error('The preview build failed. Check the worker logs.');
        }
      }
      throw new Error('The preview build timed out.');
    },
    onSuccess: () => {
      setIframeKey((k) => k + 1);
      toast.success('Preview updated.');
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const renderScene = useMutation({
    mutationFn: async () => {
      const { jobId } = await api.post<{ jobId: string }>(`/api/scenes/${sceneId}/render`);
      for (let i = 0; i < 600; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const { job } = await api.get<{ job: { status: string } }>(`/api/jobs/${jobId}`);
        if (job.status === 'succeeded') {
          downloadFile(jobId);
          return;
        }
        if (job.status === 'failed' || job.status === 'cancelled') {
          throw new Error('The render failed. Check the worker logs.');
        }
      }
      throw new Error('The render timed out; it may still finish on the server.');
    },
    onSuccess: () => {
      toast.success('Render finished — download started.');
      void queryClient.invalidateQueries({ queryKey: ['scene', sceneId] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const exportProject = useMutation({
    mutationFn: async () => {
      const { jobId } = await api.post<{ jobId: string }>(`/api/projects/${projectId}/render`);
      for (let i = 0; i < 1200; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const { job } = await api.get<{ job: { status: string } }>(`/api/jobs/${jobId}`);
        if (job.status === 'succeeded') {
          downloadFile(jobId);
          return;
        }
        if (job.status === 'failed' || job.status === 'cancelled') {
          throw new Error('The export failed. Check the worker logs.');
        }
      }
      throw new Error('The export timed out; it may still finish on the server.');
    },
    onSuccess: () => toast.success('Export finished — download started.'),
    onError: (error: Error) => toast.error(error.message),
  });

  const [exportTsBusy, setExportTsBusy] = useState(false);

  // A standalone TypeScript Remotion project (zip): npm install && npx remotion studio.
  const exportTypeScript = async () => {
    setExportTsBusy(true);
    try {
      const response = await fetch(`/api/projects/${projectId}/export-typescript`);
      if (!response.ok) {
        const detail = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(detail?.message ?? 'The export failed.');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${(scene?.title ?? 'project').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-remotion-project.zip`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      toast.success('TypeScript project exported — npm install, then npx remotion studio.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The export failed.');
    } finally {
      setExportTsBusy(false);
    }
  };

  const src = `${previewOrigin}/p/${sceneId}/index.html?t=${encodeURIComponent(previewToken)}`;
  const sandbox = previewSandboxForOrigins(previewOrigin, appOrigin);
  const scene = sceneData?.scene;

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <div className='flex items-center justify-between border-b border-border px-3 py-1.5'>
        <div className='flex items-center gap-1'>
          <Button
            variant={tab === 'preview' ? 'secondary' : 'ghost'}
            size='sm'
            onClick={() => setTab('preview')}
          >
            <Eye />
            Preview
          </Button>
          <Button
            variant={tab === 'code' ? 'secondary' : 'ghost'}
            size='sm'
            onClick={() => setTab('code')}
          >
            <Code2 />
            Code
          </Button>
        </div>
        <div className='flex items-center gap-1'>
          <Button
            variant='ghost'
            size='sm'
            disabled={rebuild.isPending}
            onClick={() => rebuild.mutate()}
            title='Rebuild the preview bundle'
          >
            {rebuild.isPending ? <Loader2 className='animate-spin' /> : <RefreshCw />}
            Rebuild preview
          </Button>
          <Button
            variant='ghost'
            size='sm'
            disabled={renderScene.isPending}
            onClick={() => renderScene.mutate()}
            title='Render this scene to MP4'
          >
            {renderScene.isPending ? <Loader2 className='animate-spin' /> : <Download />}
            Render
          </Button>
          <Button
            variant='ghost'
            size='sm'
            disabled={exportTsBusy}
            onClick={() => void exportTypeScript()}
            title='Export as a standalone TypeScript Remotion project (zip)'
          >
            {exportTsBusy ? <Loader2 className='animate-spin' /> : <FileCode2 />}
            TS project
          </Button>
          <Button
            variant='outline'
            size='sm'
            disabled={exportProject.isPending}
            onClick={() => exportProject.mutate()}
            title='Export the whole project as one video'
          >
            {exportProject.isPending ? <Loader2 className='animate-spin' /> : <Clapperboard />}
            Export project
          </Button>
        </div>
      </div>

      <div className={cn('min-h-0 flex-1', tab === 'preview' ? 'block' : 'hidden')}>
        {scene ? (
          <div className='flex h-full items-center justify-center bg-black/60 p-4'>
            <div
              className='max-h-full max-w-full shadow-2xl'
              style={{
                aspectRatio: `${scene.width} / ${scene.height}`,
                width: 'min(100%, 1280px)',
              }}
            >
              <iframe
                key={iframeKey}
                ref={iframeRef}
                src={src}
                title={`Preview: ${scene.title}`}
                className='h-full w-full border-0 bg-black'
                sandbox={sandbox}
                allow='autoplay; fullscreen'
              />
            </div>
          </div>
        ) : (
          <div className='flex h-full items-center justify-center text-sm text-muted-foreground'>
            <Loader2 className='mr-2 h-4 w-4 animate-spin' /> Loading preview…
          </div>
        )}
      </div>

      <div className={cn('min-h-0 flex-1', tab === 'code' ? 'block' : 'hidden')}>
        <CodeViewer sceneId={sceneId} />
      </div>
    </div>
  );
}
