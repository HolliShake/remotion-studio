'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Volume2, VolumeX } from 'lucide-react';
import { api } from '@/shared/api-client';
import { cn } from '@/shared/utils';
import { useTimelineStore } from './timeline-store';
import type { TrackDTO } from '@/modules/timeline/application/queries';

/** dB readout like a mixer: 100% = 0 dB, 0% = −∞. */
const percentToDb = (percent: number): string => {
  if (percent <= 0) return '−∞';
  const db = 20 * Math.log10(percent / 100);
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)}`;
};

/** One channel strip per track, Kdenlive-style: fader + mute + solo. */
function TrackStrip({
  track,
  onPatch,
}: {
  track: TrackDTO;
  onPatch: (patch: Record<string, unknown>) => void;
}) {
  // The fader is local while dragging; the server value wins when it changes.
  const [fader, setFader] = useState({ server: track.volume, local: track.volume });
  if (fader.server !== track.volume) {
    setFader({ server: track.volume, local: track.volume });
  }
  const volume = fader.local;

  const commit = (): void => {
    if (fader.local === fader.server) return;
    onPatch({ volume: fader.local });
  };

  return (
    <div className='flex w-20 shrink-0 flex-col items-center gap-1.5 rounded-md border border-border bg-card/50 px-1.5 py-2'>
      <div className='w-full truncate text-center text-[11px] font-medium' title={track.title}>
        {track.type === 'audio' ? '♪ ' : '▶ '}
        {track.title}
      </div>
      <div className='relative flex h-28 items-center justify-center'>
        <input
          type='range'
          min={0}
          max={150}
          step={1}
          value={volume}
          title={`Gain ${volume}% (${percentToDb(volume)} dB)`}
          onChange={(event) => setFader({ ...fader, local: Number(event.target.value) })}
          onPointerUp={commit}
          onMouseUp={commit}
          onKeyUp={commit}
          onTouchEnd={commit}
          className='h-28 w-28 cursor-pointer accent-primary'
          style={{ writingMode: 'vertical-lr', direction: 'rtl' }}
        />
        <div className='pointer-events-none absolute inset-y-1 left-1 w-1 rounded bg-border' />
      </div>
      <div className='text-[10px] tabular-nums text-muted-foreground'>
        {volume}% · {percentToDb(volume)} dB
      </div>
      <div className='flex gap-1'>
        <button
          type='button'
          onClick={() => onPatch({ muted: !track.muted })}
          title='Mute this track'
          className={cn(
            'h-6 w-7 rounded border text-[11px] font-semibold transition-colors',
            track.muted
              ? 'border-red-500/60 bg-red-500/30 text-red-200'
              : 'border-border text-muted-foreground hover:text-foreground',
          )}
        >
          M
        </button>
        <button
          type='button'
          onClick={() => onPatch({ solo: !track.solo })}
          title='Solo: silence every other track'
          className={cn(
            'h-6 w-7 rounded border text-[11px] font-semibold transition-colors',
            track.solo
              ? 'border-amber-400/60 bg-amber-400/30 text-amber-100'
              : 'border-border text-muted-foreground hover:text-foreground',
          )}
        >
          S
        </button>
      </div>
    </div>
  );
}

/** Master strip: drives the preview player's volume through the shared store. */
function MasterStrip() {
  const masterVolume = useTimelineStore((s) => s.masterVolume);
  const masterMuted = useTimelineStore((s) => s.masterMuted);
  const setMasterVolume = useTimelineStore((s) => s.setMasterVolume);
  const setMasterMuted = useTimelineStore((s) => s.setMasterMuted);
  const [fader, setFader] = useState({
    server: Math.round(masterVolume * 100),
    local: Math.round(masterVolume * 100),
  });
  if (fader.server !== Math.round(masterVolume * 100)) {
    setFader({
      server: Math.round(masterVolume * 100),
      local: Math.round(masterVolume * 100),
    });
  }
  const volume = fader.local;

  const commit = (): void => {
    if (fader.local === fader.server) return;
    setMasterVolume(fader.local / 100);
  };

  return (
    <div className='flex w-20 shrink-0 flex-col items-center gap-1.5 rounded-md border border-primary/40 bg-primary/5 px-1.5 py-2'>
      <div className='w-full truncate text-center text-[11px] font-semibold'>Master</div>
      <div className='flex h-28 items-center justify-center'>
        <input
          type='range'
          min={0}
          max={150}
          step={1}
          value={volume}
          title={`Master ${volume}% (${percentToDb(volume)} dB)`}
          onChange={(event) => setFader({ ...fader, local: Number(event.target.value) })}
          onPointerUp={commit}
          onMouseUp={commit}
          onKeyUp={commit}
          onTouchEnd={commit}
          className='h-28 w-28 cursor-pointer accent-primary'
          style={{ writingMode: 'vertical-lr', direction: 'rtl' }}
        />
      </div>
      <div className='text-[10px] tabular-nums text-muted-foreground'>
        {volume}% · {percentToDb(volume)} dB
      </div>
      <button
        type='button'
        onClick={() => setMasterMuted(!masterMuted)}
        title='Mute the whole preview'
        className={cn(
          'flex h-6 w-12 items-center justify-center gap-1 rounded border text-[11px] font-semibold transition-colors',
          masterMuted
            ? 'border-red-500/60 bg-red-500/30 text-red-200'
            : 'border-border text-muted-foreground hover:text-foreground',
        )}
      >
        {masterMuted ? <VolumeX className='h-3 w-3' /> : <Volume2 className='h-3 w-3' />}
        {masterMuted ? 'Muted' : 'Mute'}
      </button>
    </div>
  );
}

/**
 * The Audio Mixer: one strip per track plus master. Track changes recompile
 * the timeline; master volume controls the preview player directly.
 */
export function AudioMixer({ sceneId, tracks }: { sceneId: string; tracks: TrackDTO[] }) {
  const queryClient = useQueryClient();
  const masterVolume = useTimelineStore((s) => s.masterVolume);
  const masterMuted = useTimelineStore((s) => s.masterMuted);

  // Re-apply the master state whenever it changes (and after iframe reloads).
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent('studio:master-audio', {
        detail: { volume: masterVolume, muted: masterMuted },
      }),
    );
  }, [masterVolume, masterMuted]);

  const patchTrack = useMutation({
    mutationFn: async ({ trackId, patch }: { trackId: string; patch: Record<string, unknown> }) =>
      api.patch(`/api/tracks/${trackId}`, patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['scene', sceneId] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <div className='flex items-stretch gap-2 overflow-x-auto border-b border-border bg-background/60 px-3 py-2'>
      {tracks.map((track) => (
        <TrackStrip
          key={track.id}
          track={track}
          onPatch={(patch) => patchTrack.mutate({ trackId: track.id, patch })}
        />
      ))}
      <MasterStrip />
      <p className='max-w-44 shrink-0 self-center text-[10px] leading-relaxed text-muted-foreground'>
        Faders set each track&apos;s gain (150% max). Mute silences a track; Solo keeps only the
        soloed tracks audible. Master controls the preview playback.
      </p>
    </div>
  );
}
