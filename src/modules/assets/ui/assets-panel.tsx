'use client';

import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useDropzone } from 'react-dropzone';
import { FileAudio, FileVideo, FileImage, FileType as FileIcon, Loader2 } from 'lucide-react';
import { api } from '@/shared/api-client';
import { cn } from '@/shared/utils';
import type { AssetDTO } from '@/modules/assets/domain/asset';

const ICONS = {
  audio: FileAudio,
  video: FileVideo,
  image: FileImage,
  font: FileIcon,
} as const;

export function AssetsPanel({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['assets', projectId],
    queryFn: () => api.get<{ assets: AssetDTO[] }>(`/api/projects/${projectId}/assets`),
  });

  const remove = useMutation({
    mutationFn: (assetId: string) => api.delete(`/api/assets/${assetId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['assets', projectId] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const [uploading, setUploading] = useState(0);
  const onDrop = useCallback(
    async (files: File[]) => {
      for (const file of files) {
        setUploading((n) => n + 1);
        try {
          await api.upload(`/api/projects/${projectId}/assets`, file);
          toast.success(`Uploaded ${file.name}.`);
        } catch (error) {
          toast.error(error instanceof Error ? error.message : 'Upload failed.');
        } finally {
          setUploading((n) => n - 1);
          await queryClient.invalidateQueries({ queryKey: ['assets', projectId] });
        }
      }
    },
    [projectId, queryClient],
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: (files) => void onDrop(files),
    noClick: false,
    accept: {
      'audio/*': ['.wav', '.mp3', '.m4a', '.ogg'],
      'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.gif'],
      'video/*': ['.mp4', '.webm'],
      'font/woff2': ['.woff2'],
    },
  });

  const assets = data?.assets ?? [];

  return (
    <div className='flex min-h-0 flex-1 flex-col'>
      <div className='px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
        Assets
      </div>
      <div className='px-2'>
        <div
          {...getRootProps()}
          className={cn(
            'cursor-pointer rounded-lg border border-dashed px-3 py-3 text-center text-xs transition-colors',
            isDragActive
              ? 'border-primary bg-primary/10 text-foreground'
              : 'border-border text-muted-foreground hover:border-primary/50',
          )}
        >
          <input {...getInputProps()} />
          {uploading > 0 ? (
            <span className='inline-flex items-center gap-2'>
              <Loader2 className='h-3.5 w-3.5 animate-spin' /> Uploading {uploading}…
            </span>
          ) : (
            'Drop files or click to upload'
          )}
        </div>
      </div>
      <div className='min-h-0 flex-1 overflow-y-auto px-2 py-2'>
        {assets.length === 0 ? (
          <p className='px-2 text-xs text-muted-foreground'>
            No assets yet. Mention them in prompts with @.
          </p>
        ) : (
          <ul className='space-y-1'>
            {assets.map((asset) => {
              const Icon = ICONS[asset.kind];
              return (
                <li
                  key={asset.id}
                  className='group flex items-center gap-2 rounded-md border border-transparent px-2 py-1.5 text-sm hover:bg-accent/60'
                  title={asset.name}
                >
                  <Icon className='h-4 w-4 shrink-0 text-muted-foreground' />
                  <span className='min-w-0 flex-1 truncate'>{asset.name}</span>
                  {asset.durationMs ? (
                    <span className='text-[10px] text-muted-foreground'>
                      {(asset.durationMs / 1000).toFixed(1)}s
                    </span>
                  ) : null}
                  <button
                    className='rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-accent group-hover:opacity-100'
                    title='Delete asset'
                    aria-label='Delete asset'
                    onClick={() => {
                      if (window.confirm(`Delete asset ${asset.name}?`)) {
                        remove.mutate(asset.id);
                      }
                    }}
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
