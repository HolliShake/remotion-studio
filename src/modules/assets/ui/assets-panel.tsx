'use client';

import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useDropzone } from 'react-dropzone';
import {
  FileAudio,
  FileVideo,
  FileImage,
  FileType as FileIcon,
  Loader2,
  Mic,
  Plus,
} from 'lucide-react';
import { api } from '@/shared/api-client';
import { cn } from '@/shared/utils';
import type { AssetDTO } from '@/modules/assets/domain/asset';
import { Button } from '@/shared/ui/button';

export type VoicePresetDTO = {
  id: string;
  label: string;
  available: boolean;
  unavailableReason?: string;
};

type SpeechStatusDTO = {
  available: boolean;
  provider: string;
  detail: string;
  model: string;
  engine?: string;
  language?: string;
  voice?: string;
  presets: VoicePresetDTO[];
};

type AttachedSpeech = {
  itemId: string;
  assetId: string;
  durationMs: number | null;
  startFrame: number;
  durationInFrames: number;
};

const ICONS = {
  audio: FileAudio,
  video: FileVideo,
  image: FileImage,
  font: FileIcon,
} as const;

export function AssetsPanel({
  projectId,
  sceneId,
}: {
  projectId: string;
  /** Active scene: speech is attached to its audio track. */
  sceneId: string | null;
}) {
  const queryClient = useQueryClient();
  const invalidateTimeline = () => {
    if (sceneId) void queryClient.invalidateQueries({ queryKey: ['scene', sceneId] });
  };

  const speechStatus = useQuery({
    queryKey: ['speech-status'],
    queryFn: () => api.get<SpeechStatusDTO>('/api/speech/status'),
    staleTime: 60_000,
  });

  const [speechText, setSpeechText] = useState('');
  const [presetId, setPresetId] = useState('');
  const speak = useMutation({
    mutationFn: async (input: { text: string; voice?: string }) =>
      api.post<AttachedSpeech>(`/api/scenes/${sceneId}/speech`, input),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['assets', projectId] });
      invalidateTimeline();
    },
    onSuccess: (result) => {
      setSpeechText('');
      toast.success(
        `Speech added to the audio track (${((result.durationMs ?? 0) / 1000).toFixed(1)}s).`,
      );
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const attach = useMutation({
    mutationFn: async (assetId: string) =>
      api.post<{ itemId: string }>(`/api/scenes/${sceneId}/audio`, { assetId }),
    onSettled: invalidateTimeline,
    onSuccess: () => toast.success('Audio clip added to the scene.'),
    onError: (error: Error) => toast.error(error.message),
  });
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
      {sceneId ? (
        <div className='mt-2 border-t border-border px-2 pt-2'>
          <div className='flex items-center justify-between px-1'>
            <span className='inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
              <Mic className='h-3 w-3' /> Text to speech
            </span>
            <span
              className='max-w-[55%] truncate text-[10px] text-muted-foreground'
              title={speechStatus.data?.detail}
            >
              {speechStatus.data?.available
                ? `${speechStatus.data.engine ?? speechStatus.data.provider}${speechStatus.data.voice ? ` · ${speechStatus.data.voice}` : ''}`
                : 'not configured'}
            </span>
          </div>
          <select
            className='mt-1 w-full rounded-md border border-border bg-background px-1.5 py-1 text-xs text-foreground outline-none focus:border-primary'
            aria-label='Voice preset'
            value={presetId}
            disabled={!sceneId}
            onChange={(event) => setPresetId(event.target.value)}
          >
            <option value=''>Default voice</option>
            {(speechStatus.data?.presets ?? []).map((preset) => (
              <option
                key={preset.id}
                value={preset.id}
                disabled={!preset.available}
                title={preset.available ? undefined : preset.unavailableReason}
              >
                {preset.label}
                {preset.available ? '' : ' — not available on this provider'}
              </option>
            ))}
          </select>
          <textarea
            className='mt-1 w-full resize-none rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground outline-none focus:border-primary'
            rows={3}
            placeholder='Type what the narrator should say…'
            value={speechText}
            disabled={!sceneId}
            onChange={(event) => setSpeechText(event.target.value)}
          />
          <Button
            variant='secondary'
            size='sm'
            className='mt-1 w-full'
            disabled={
              !sceneId ||
              speechText.trim().length === 0 ||
              speak.isPending ||
              speechStatus.data?.available === false
            }
            title={speechStatus.data?.available === false ? speechStatus.data.detail : undefined}
            onClick={() =>
              sceneId &&
              speak.mutate({
                text: speechText.trim(),
                ...(presetId ? { voice: presetId } : {}),
              })
            }
          >
            {speak.isPending ? (
              <Loader2 className='h-3.5 w-3.5 animate-spin' />
            ) : (
              <Mic className='h-3.5 w-3.5' />
            )}
            {speak.isPending ? 'Speaking…' : 'Generate speech for this scene'}
          </Button>
        </div>
      ) : null}
      <div className='min-h-0 flex-1 overflow-y-auto px-2 py-2'>
        {assets.length === 0 ? (
          <p className='px-2 text-xs text-muted-foreground'>
            No assets yet. Drop audio, images or video here, or generate speech below.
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
                  {asset.kind === 'audio' && sceneId ? (
                    <button
                      className='rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100'
                      title='Add to the audio track of this scene'
                      aria-label='Add to scene'
                      disabled={attach.isPending && attach.variables === asset.id}
                      onClick={() => attach.mutate(asset.id)}
                    >
                      <Plus className='h-3.5 w-3.5' />
                    </button>
                  ) : null}
                  {asset.origin === 'generated' ? (
                    <span className='rounded bg-primary/10 px-1 text-[9px] uppercase text-primary'>
                      tts
                    </span>
                  ) : null}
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
