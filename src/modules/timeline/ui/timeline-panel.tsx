'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Timeline, type TimelineState as EngineState } from '@xzdarcy/react-timeline-editor';
import '@xzdarcy/react-timeline-editor/dist/react-timeline-editor.css';
import type { TimelineAction, TimelineRow } from '@xzdarcy/timeline-engine';
import {
  ChevronDown,
  Film,
  Lock,
  LockOpen,
  Plus,
  SlidersHorizontal,
  Trash2,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api } from '@/shared/api-client';
import { Button } from '@/shared/ui/button';
import { cn, formatFramesAsFullTimecode, formatFramesAsTimecode } from '@/shared/utils';
import { TRANSITION_EFFECTS } from '@/modules/effects/domain/effects-catalog';
import {
  SCENE_DRAG_MIME,
  SCENE_FPS_OPTIONS,
  type SceneDragPayload,
} from '@/modules/scenes/ui/scenes-panel';
import { useTimelineStore } from './timeline-store';
import { AudioMixer } from './audio-mixer';
import type { SceneTimelineDTO, TrackDTO } from '@/modules/timeline/application/queries';

const DEFAULT_ITEM_FRAMES = 90;

const STATUS_COLORS: Record<string, string> = {
  draft: 'bg-slate-500/40 border-slate-400/50 text-slate-100',
  generating: 'bg-amber-500/40 border-amber-400/50 text-amber-50',
  ready: 'bg-emerald-500/40 border-emerald-400/50 text-emerald-50',
  stale: 'bg-violet-500/40 border-violet-400/50 text-violet-50',
  failed: 'bg-red-500/40 border-red-400/50 text-red-50',
};

/** Scene-remix clips: distinct from prompt/asset items at a glance. */
const SCENE_CLIP_STYLE = 'bg-indigo-500/40 border-indigo-300/60 text-indigo-50';

const STATUS_DOTS: Record<string, string> = {
  draft: 'bg-slate-300',
  generating: 'bg-amber-300',
  ready: 'bg-emerald-300',
  stale: 'bg-violet-300',
  failed: 'bg-red-300',
};

/** Compact icon button used inside the dense Kdenlive track headers. */
function HeaderButton({
  title,
  active,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type='button'
      title={title}
      onClick={onClick}
      className={cn(
        'flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
        active && 'bg-accent text-foreground',
      )}
    >
      {children}
    </button>
  );
}

export function TimelinePanel({ sceneId, fps }: { sceneId: string; fps: number }) {
  const queryClient = useQueryClient();
  const engineRef = useRef<EngineState | null>(null);
  const timelineRootRef = useRef<HTMLDivElement | null>(null);
  const [mixerOpen, setMixerOpen] = useState(false);
  // Drop preview while dragging a scene over a track (remix).
  const [dropPreview, setDropPreview] = useState<{
    trackId: string;
    startFrame: number;
    durationFrames: number;
    left: number;
    top: number;
    width: number;
  } | null>(null);

  const { data } = useQuery({
    queryKey: ['scene', sceneId],
    queryFn: () =>
      api.get<{ scene: { fps: number; durationInFrames: number }; timeline: SceneTimelineDTO }>(
        `/api/scenes/${sceneId}`,
      ),
  });

  const playheadFrame = useTimelineStore((s) => s.playheadFrame);
  const setPlayhead = useTimelineStore((s) => s.setPlayhead);
  const zoom = useTimelineStore((s) => s.zoom);
  const selectedItemId = useTimelineStore((s) => s.selectedItemId);
  const select = useTimelineStore((s) => s.select);
  const masterVolume = useTimelineStore((s) => s.masterVolume);
  const masterMuted = useTimelineStore((s) => s.masterMuted);
  const setMasterVolume = useTimelineStore((s) => s.setMasterVolume);
  const setMasterMuted = useTimelineStore((s) => s.setMasterMuted);
  const draggedScene = useTimelineStore((s) => s.draggedScene);
  const setDraggedScene = useTimelineStore((s) => s.setDraggedScene);

  const tracks: TrackDTO[] = useMemo(() => data?.timeline.tracks ?? [], [data?.timeline.tracks]);

  // Kdenlive stacking: video tracks newest on top (V2 above V1), then audio
  // tracks below (A1, A2). Display-only: the compiler still uses positions.
  const displayTracks = useMemo(() => {
    const videos = tracks.filter((t) => t.type === 'video').sort((a, b) => b.position - a.position);
    const audios = tracks.filter((t) => t.type === 'audio').sort((a, b) => a.position - b.position);
    return [...videos, ...audios];
  }, [tracks]);

  // V1/V2/A1/A2 badges numbered by position order within the type.
  const badgeById = useMemo(() => {
    const map = new Map<string, string>();
    for (const type of ['video', 'audio'] as const) {
      tracks
        .filter((t) => t.type === type)
        .sort((a, b) => a.position - b.position)
        .forEach((t, index) => map.set(t.id, `${type === 'video' ? 'V' : 'A'}${index + 1}`));
    }
    return map;
  }, [tracks]);

  const trackById = useMemo(
    () => new Map(displayTracks.map((track) => [track.id, track])),
    [displayTracks],
  );

  // The editor rows derive directly from the server data; a drag commits on
  // pointer release and the query invalidation re-renders with new values.
  const rows: TimelineRow[] = useMemo(
    () =>
      displayTracks.map((track) => ({
        id: track.id,
        actions: track.items.map((item) => ({
          id: item.id,
          start: item.startFrame / fps,
          end: (item.startFrame + item.durationInFrames) / fps,
          effectId: track.type,
        })),
      })),
    [displayTracks, fps],
  );

  // Keep the editor's playhead in sync with the preview iframe state.
  const lastSyncedRef = useRef(-1);
  useEffect(() => {
    if (playheadFrame === lastSyncedRef.current) return;
    lastSyncedRef.current = playheadFrame;
    engineRef.current?.setTime(playheadFrame / fps);
  }, [playheadFrame, fps]);

  // Forward the master volume to the preview player (this panel is always
  // mounted while a scene is open, so the mixer stays in sync too).
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent('studio:master-audio', {
        detail: { volume: masterVolume, muted: masterMuted },
      }),
    );
  }, [masterVolume, masterMuted]);

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['scene', sceneId] });
  }, [queryClient, sceneId]);

  const saveGeometry = useMutation({
    mutationFn: async (input: { itemId: string; startFrame: number; durationInFrames: number }) =>
      api.patch(`/api/items/${input.itemId}`, {
        startFrame: input.startFrame,
        durationInFrames: input.durationInFrames,
      }),
    onSettled: invalidate,
    onError: (error: Error) => toast.error(error.message),
  });

  const addItem = useMutation({
    mutationFn: async (input: {
      trackId: string;
      source: 'prompt';
      startFrame: number;
      durationInFrames: number;
    }) => api.post<{ itemId: string }>(`/api/tracks/${input.trackId}/items`, input),
    onSettled: invalidate,
    onSuccess: (result) => {
      toast.success('Item added. Describe it on the right, then Generate.');
      select(result.itemId);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const addTrack = useMutation({
    mutationFn: (type: 'audio' | 'video') =>
      api.post<{ trackId: string }>(`/api/scenes/${sceneId}/tracks`, { type }),
    onSettled: invalidate,
    onError: (error: Error) => toast.error(error.message),
    onSuccess: () => toast.success('Track added.'),
  });

  // Remix: a scene dragged from the rail becomes a scene-reference clip.
  const addSceneItem = useMutation({
    mutationFn: async (input: {
      trackId: string;
      refSceneId: string;
      startFrame: number;
      durationInFrames: number;
    }) =>
      api.post<{ itemId: string }>(`/api/tracks/${input.trackId}/items`, {
        source: 'scene',
        refSceneId: input.refSceneId,
        startFrame: input.startFrame,
        durationInFrames: input.durationInFrames,
      }),
    onSettled: invalidate,
    onSuccess: (result) => {
      toast.success('Scene added as a clip — remix away.');
      select(result.itemId);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  // Changes the scene's frame rate; frame positions stay as they are.
  const setSceneFps = useMutation({
    mutationFn: async (nextFps: number) => {
      await api.patch(`/api/scenes/${sceneId}`, { fps: nextFps });
      return nextFps;
    },
    onSuccess: (nextFps) => {
      toast.success(`Scene set to ${nextFps} fps. Clip positions stay frame-accurate.`);
      invalidate();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const removeTrack = useMutation({
    mutationFn: (trackId: string) => api.delete(`/api/tracks/${trackId}`),
    onSettled: invalidate,
    onError: (error: Error) => toast.error(error.message),
  });

  const patchTrack = useMutation({
    mutationFn: async (input: { trackId: string; patch: Record<string, unknown> }) =>
      api.patch(`/api/tracks/${input.trackId}`, input.patch),
    onSettled: invalidate,
    onError: (error: Error) => toast.error(error.message),
  });

  // Applies a built-in Remotion transition between the consecutive items of a
  // video track ('none' clears it server-side).
  const setTransition = useMutation({
    mutationFn: (input: { trackId: string; transition: string }) =>
      api.patch(`/api/tracks/${input.trackId}`, { transition: input.transition }),
    onSettled: invalidate,
    onError: (error: Error) => toast.error(error.message),
  });

  const durationInFrames = data?.scene.durationInFrames ?? 300;

  const effects = useMemo(
    () => ({
      audio: { id: 'audio', name: 'Audio item' },
      video: { id: 'video', name: 'Video item' },
    }),
    [],
  );

  const itemById = useMemo(() => {
    const map = new Map<
      string,
      {
        label: string;
        status: string;
        effectCount: number;
        volume: number | null;
        waveform: number[] | null;
        trimStartFrame: number;
        durationInFrames: number;
        assetDurationMs: number | null;
        assetId: string | null;
        assetKind: string | null;
        source: string;
      }
    >();
    for (const track of tracks) {
      for (const item of track.items) {
        map.set(item.id, {
          label:
            item.source === 'asset'
              ? (item.mentionedAssets[0]?.name ?? 'Asset')
              : item.source === 'scene'
                ? (item.refSceneTitle ?? 'Scene')
                : item.prompt?.split('\n')[0]?.slice(0, 30) || 'Prompt',
          status: item.status,
          effectCount: item.effects.length,
          volume: item.source === 'asset' ? item.volume : null,
          waveform: item.waveform,
          trimStartFrame: item.trimStartFrame,
          durationInFrames: item.durationInFrames,
          assetDurationMs: item.assetDurationMs,
          assetId: item.assetId,
          assetKind: item.assetKind,
          source: item.source,
        });
      }
    }
    return map;
  }, [tracks]);

  // Master mini-fader: local while dragging, store value wins when it changes.
  const [masterFader, setMasterFader] = useState({
    server: Math.round(masterVolume * 100),
    local: Math.round(masterVolume * 100),
  });
  if (masterFader.server !== Math.round(masterVolume * 100)) {
    setMasterFader({
      server: Math.round(masterVolume * 100),
      local: Math.round(masterVolume * 100),
    });
  }

  // ── Scene remix drop zone ────────────────────────────────────────────────
  // Maps a pointer position inside the timeline to (track, frame) using the
  // editor's own DOM geometry: rows are 44px tall and one second is
  // 90*zoom pixels wide, exactly like the rows passed to the engine.
  const ROW_HEIGHT = 44;
  const computeDrop = (event: React.DragEvent<HTMLDivElement>, payload: SceneDragPayload) => {
    const root = timelineRootRef.current;
    if (!root) return null;
    const editArea = root.querySelector<HTMLElement>('.timeline-editor-edit-area');
    if (!editArea) return null;
    const rect = editArea.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    const pxPerSecond = 90 * zoom;
    const startFrame = Math.max(
      0,
      Math.round(((event.clientX - rect.left + editArea.scrollLeft) / pxPerSecond) * fps),
    );
    const rowIndex = Math.max(
      0,
      Math.min(
        displayTracks.length - 1,
        Math.floor((event.clientY - rect.top + editArea.scrollTop) / ROW_HEIGHT),
      ),
    );
    const track = displayTracks[rowIndex];
    if (!track) return null;
    const durationFrames = Math.max(3, Math.round(payload.durationSeconds * fps));
    return {
      trackId: track.id,
      startFrame,
      durationFrames,
      left: rect.left - rootRect.left + (startFrame / fps) * pxPerSecond - editArea.scrollLeft,
      top: rect.top - rootRect.top + rowIndex * ROW_HEIGHT - editArea.scrollTop,
      width: (durationFrames / fps) * pxPerSecond,
    };
  };

  const handleSceneDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!draggedScene) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    const drop = computeDrop(event, draggedScene);
    setDropPreview((current) => {
      if (!drop) return null;
      if (
        current &&
        current.trackId === drop.trackId &&
        current.startFrame === drop.startFrame &&
        current.durationFrames === drop.durationFrames &&
        Math.abs(current.left - drop.left) < 0.5 &&
        Math.abs(current.top - drop.top) < 0.5 &&
        Math.abs(current.width - drop.width) < 0.5
      ) {
        return current;
      }
      return drop;
    });
  };

  const handleSceneDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDropPreview(null);
    setDraggedScene(null);
    let payload: SceneDragPayload | null = null;
    const raw = event.dataTransfer.getData(SCENE_DRAG_MIME);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as SceneDragPayload;
        if (parsed && typeof parsed.sceneId === 'string') payload = parsed;
      } catch {
        // fall through to the store copy
      }
    }
    payload = payload ?? draggedScene;
    if (!payload) return;
    const drop = computeDrop(event, payload);
    if (!drop) return;
    addSceneItem.mutate({
      trackId: drop.trackId,
      refSceneId: payload.sceneId,
      startFrame: drop.startFrame,
      durationInFrames: drop.durationFrames,
    });
  };

  return (
    <div className='flex h-full flex-col'>
      <div className='flex items-center justify-between border-b border-border px-3 py-1.5'>
        <div className='flex items-center gap-2 text-xs text-muted-foreground'>
          <span className='font-mono text-foreground'>
            {formatFramesAsTimecode(playheadFrame, fps)}
          </span>
          <span>·</span>
          <span>
            frame {playheadFrame} / {durationInFrames}
          </span>
          <select
            className='h-6 rounded border border-border bg-background px-1 text-[10px] text-muted-foreground'
            value={fps}
            title='Scene frame rate (used for preview and final render)'
            onChange={(event) => {
              const nextFps = Number(event.target.value);
              if (nextFps !== fps) setSceneFps.mutate(nextFps);
            }}
          >
            {[...new Set([fps, ...SCENE_FPS_OPTIONS])]
              .sort((a, b) => a - b)
              .map((value) => (
                <option key={value} value={value}>
                  {value} fps
                </option>
              ))}
          </select>
        </div>
        <div className='flex items-center gap-1'>
          <Button
            variant='ghost'
            size='icon'
            title='Add video track'
            onClick={() => addTrack.mutate('video')}
          >
            <Plus />
          </Button>
          <Button
            variant='ghost'
            size='sm'
            title='Add audio track'
            onClick={() => addTrack.mutate('audio')}
          >
            + Audio track
          </Button>
          <span className='mx-1 h-4 w-px bg-border' />
          <Button
            variant='ghost'
            size='icon'
            title='Zoom out'
            aria-label='Zoom out'
            onClick={() =>
              useTimelineStore.getState().setZoom(useTimelineStore.getState().zoom / 1.4)
            }
          >
            <ZoomOut />
          </Button>
          <Button
            variant='ghost'
            size='icon'
            title='Zoom in'
            aria-label='Zoom in'
            onClick={() =>
              useTimelineStore.getState().setZoom(useTimelineStore.getState().zoom * 1.4)
            }
          >
            <ZoomIn />
          </Button>
          <span className='mx-1 h-4 w-px bg-border' />
          <Button
            variant='ghost'
            size='icon'
            title='Audio mixer'
            aria-label='Audio mixer'
            onClick={() => setMixerOpen((open) => !open)}
          >
            <SlidersHorizontal />
          </Button>
        </div>
      </div>
      {mixerOpen ? <AudioMixer sceneId={sceneId} tracks={tracks} /> : null}
      <div className='min-h-0 flex-1 overflow-hidden'>
        <div className='flex h-full'>
          {/* Kdenlive header column: master row on top, then one row per track. */}
          <div className='flex w-52 shrink-0 flex-col border-r border-border'>
            <div className='flex h-8 shrink-0 items-center gap-1 border-b border-border px-2'>
              <ChevronDown className='h-3.5 w-3.5 text-muted-foreground' />
              <span className='text-[11px] font-medium'>Master</span>
              <div className='ml-auto flex items-center gap-1'>
                <input
                  type='range'
                  min={0}
                  max={150}
                  step={1}
                  value={masterFader.local}
                  title={`Master volume ${masterFader.local}%`}
                  onChange={(event) =>
                    setMasterFader({ ...masterFader, local: Number(event.target.value) })
                  }
                  onPointerUp={() => setMasterVolume(masterFader.local / 100)}
                  onKeyUp={() => setMasterVolume(masterFader.local / 100)}
                  className='h-1 w-14 cursor-pointer accent-primary'
                />
                <HeaderButton
                  title={masterMuted ? 'Unmute preview' : 'Mute preview'}
                  active={masterMuted}
                  onClick={() => setMasterMuted(!masterMuted)}
                >
                  {masterMuted ? (
                    <VolumeX className='h-3.5 w-3.5' />
                  ) : (
                    <Volume2 className='h-3.5 w-3.5' />
                  )}
                </HeaderButton>
              </div>
            </div>
            <div className='flex-1 overflow-y-auto'>
              {displayTracks.map((track) => (
                <div
                  key={track.id}
                  className={cn(
                    'group flex h-11 flex-col justify-center gap-0.5 border-b border-border/50 px-2',
                    track.locked && 'bg-accent/30',
                  )}
                >
                  <div className='flex min-w-0 items-center gap-1.5'>
                    <span
                      className={cn(
                        'shrink-0 rounded px-1 text-[10px] font-bold leading-4',
                        track.type === 'video'
                          ? 'bg-emerald-500 text-emerald-950'
                          : 'bg-cyan-500 text-cyan-950',
                      )}
                    >
                      {badgeById.get(track.id) ?? (track.type === 'video' ? 'V' : 'A')}
                    </span>
                    <span className='truncate text-xs font-medium' title={track.title}>
                      {track.title}
                    </span>
                    <span className='ml-auto shrink-0 text-[9px] tabular-nums text-muted-foreground'>
                      {track.items.length}
                    </span>
                  </div>
                  <div className='flex items-center gap-0.5'>
                    <HeaderButton
                      title={track.muted ? 'Unmute track' : 'Mute track'}
                      active={track.muted}
                      onClick={() =>
                        patchTrack.mutate({ trackId: track.id, patch: { muted: !track.muted } })
                      }
                    >
                      {track.muted ? (
                        <VolumeX className='h-3.5 w-3.5' />
                      ) : (
                        <Volume2 className='h-3.5 w-3.5' />
                      )}
                    </HeaderButton>
                    <HeaderButton
                      title='Solo: silence every other track'
                      active={track.solo}
                      onClick={() =>
                        patchTrack.mutate({ trackId: track.id, patch: { solo: !track.solo } })
                      }
                    >
                      <span className='text-[10px] font-bold'>S</span>
                    </HeaderButton>
                    <HeaderButton
                      title={track.locked ? 'Unlock track' : 'Lock track (blocks all edits)'}
                      active={track.locked}
                      onClick={() =>
                        patchTrack.mutate({ trackId: track.id, patch: { locked: !track.locked } })
                      }
                    >
                      {track.locked ? (
                        <Lock className='h-3.5 w-3.5' />
                      ) : (
                        <LockOpen className='h-3.5 w-3.5' />
                      )}
                    </HeaderButton>
                    {track.type === 'video' ? (
                      <select
                        className='h-5 max-w-[74px] rounded border border-border bg-background px-1 text-[9px] text-muted-foreground'
                        value={track.transition ?? 'none'}
                        title='Transition between consecutive items'
                        onChange={(event) =>
                          setTransition.mutate({
                            trackId: track.id,
                            transition: event.target.value,
                          })
                        }
                      >
                        <option value='none'>⇥ none</option>
                        {TRANSITION_EFFECTS.map((effect) => (
                          <option key={effect.id} value={effect.id}>
                            {effect.name}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    <div className='ml-auto flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100'>
                      <HeaderButton
                        title='Add prompt item at playhead'
                        onClick={() => {
                          const start = Math.round(useTimelineStore.getState().playheadFrame);
                          addItem.mutate({
                            trackId: track.id,
                            source: 'prompt',
                            startFrame: start,
                            durationInFrames: DEFAULT_ITEM_FRAMES,
                          });
                        }}
                      >
                        <Plus className='h-3.5 w-3.5' />
                      </HeaderButton>
                      <HeaderButton
                        title='Delete track'
                        onClick={() => {
                          if (window.confirm(`Delete track "${track.title}" and its items?`)) {
                            removeTrack.mutate(track.id);
                          }
                        }}
                      >
                        <Trash2 className='h-3.5 w-3.5' />
                      </HeaderButton>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div
            ref={timelineRootRef}
            className='relative min-w-0 flex-1'
            onDragOver={(event) => handleSceneDragOver(event)}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setDropPreview(null);
              }
            }}
            onDrop={(event) => handleSceneDrop(event)}
          >
            <Timeline
              editorData={rows}
              effects={effects}
              scale={1}
              scaleSplitCount={fps}
              scaleWidth={90 * zoom}
              rowHeight={44}
              gridSnap
              dragLine
              autoScroll
              style={{ width: '100%', height: '100%' }}
              onChange={() => {
                // The optimistic edit lives inside the editor; the committed
                // mutation invalidates the scene query and re-renders the rows.
              }}
              ref={engineRef}
              onCursorDrag={(time) => setPlayhead(time * fps)}
              onClickTimeArea={(time) => {
                setPlayhead(time * fps);
                window.dispatchEvent(
                  new CustomEvent('studio:seek', { detail: Math.round(time * fps) }),
                );
                return false;
              }}
              getScaleRender={(scale: number) => (
                <span className='timeline-scale-label'>
                  {formatFramesAsFullTimecode(scale * fps, fps)}
                </span>
              )}
              // Locked tracks refuse drags and resizes outright.
              onActionMoving={({ row }) => !trackById.get(row.id)?.locked}
              onActionResizing={({ row }) => !trackById.get(row.id)?.locked}
              onActionMoveEnd={({ action, row }) => commitGeometry(action, row)}
              onActionResizeEnd={({ action, row }) => commitGeometry(action, row)}
              onClickAction={(_e, { action }) => select(action.id)}
              getActionRender={(action: TimelineAction, row: TimelineRow) => {
                const info = itemById.get(action.id);
                const track = trackById.get(row.id);
                const selected = selectedItemId === action.id;
                const audioClip = track?.type === 'audio' || info?.waveform != null;
                const sceneClip = info?.source === 'scene';
                return (
                  <div
                    className={cn(
                      'relative h-full w-full overflow-hidden rounded-[3px] border text-[11px] leading-tight',
                      audioClip
                        ? 'border-teal-700/70 bg-teal-950'
                        : sceneClip
                          ? SCENE_CLIP_STYLE
                          : info?.source === 'asset' && info.assetKind === 'image'
                            ? 'border-neutral-400/80 bg-neutral-300'
                            : info?.source === 'asset' && info.assetKind === 'video'
                              ? 'border-neutral-500/80 bg-neutral-400'
                              : (STATUS_COLORS[info?.status ?? 'draft'] ?? STATUS_COLORS.draft),
                      selected && 'ring-2 ring-amber-300',
                    )}
                    title={info?.label}
                  >
                    {info?.waveform ? (
                      <Waveform peaks={info.waveform} fps={fps} info={info} />
                    ) : info?.source === 'asset' && info.assetKind === 'image' && info.assetId ? (
                      <div
                        className='pointer-events-none absolute inset-0'
                        style={{
                          backgroundImage: `url(/api/assets/${info.assetId}/content)`,
                          backgroundRepeat: 'repeat-x',
                          backgroundSize: 'auto 100%',
                        }}
                      />
                    ) : info?.source === 'asset' && info.assetKind === 'video' ? (
                      <div
                        className='pointer-events-none absolute inset-0'
                        style={{
                          backgroundImage:
                            'repeating-linear-gradient(90deg, rgba(0,0,0,0.22) 0 3px, rgba(0,0,0,0.05) 3px 8px, rgba(0,0,0,0.22) 8px 11px)',
                        }}
                      />
                    ) : null}
                    <span
                      className={cn(
                        'pointer-events-none absolute left-1 top-0 flex max-w-[calc(100%-6px)] items-center gap-1 truncate py-0.5 text-[10px] font-medium',
                        audioClip
                          ? 'text-teal-50 drop-shadow'
                          : info?.source === 'asset'
                            ? 'text-neutral-900'
                            : 'text-current',
                      )}
                    >
                      {!audioClip && info?.source !== 'asset' ? (
                        sceneClip ? (
                          <Film className='h-2.5 w-2.5 shrink-0' />
                        ) : (
                          <span
                            className={cn(
                              'h-1.5 w-1.5 shrink-0 rounded-full',
                              STATUS_DOTS[info?.status ?? 'draft'] ?? STATUS_DOTS.draft,
                            )}
                          />
                        )
                      ) : null}
                      {audioClip ? '♪ ' : info?.assetKind === 'video' ? '▶ ' : ''}
                      <span className='truncate'>{info?.label}</span>
                    </span>
                    {info &&
                    ((info.volume != null && info.volume !== 100) || info.effectCount > 0) ? (
                      <span
                        className={cn(
                          'pointer-events-none absolute bottom-0.5 right-1 flex shrink-0 gap-1 rounded-full px-1 text-[9px]',
                          audioClip ? 'bg-black/40 text-teal-100' : 'bg-black/20 text-neutral-900',
                        )}
                      >
                        {info.volume != null && info.volume !== 100 ? (
                          <span title={`Clip volume ${info.volume}%`}>
                            <Volume2 className='mr-0.5 inline h-2.5 w-2.5' />
                            {info.volume}%
                          </span>
                        ) : null}
                        {info.effectCount > 0 ? (
                          <span
                            title={`${info.effectCount} effect${info.effectCount === 1 ? '' : 's'}`}
                          >
                            ✦{info.effectCount}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </div>
                );
              }}
            />
            {dropPreview ? (
              <div
                className='pointer-events-none absolute z-20 flex items-center gap-1 rounded-[3px] border border-indigo-300 bg-indigo-500/50 px-1 py-0.5 text-[10px] font-medium text-indigo-50'
                style={{
                  left: dropPreview.left,
                  top: dropPreview.top,
                  width: Math.max(18, dropPreview.width),
                  height: 44 - 4,
                }}
              >
                <Film className='h-3 w-3 shrink-0' />
                <span className='truncate'>Drop to remix</span>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );

  function commitGeometry(action: TimelineAction, row?: TimelineRow): void {
    if (row && trackById.get(row.id)?.locked) return; // blocked during the drag already
    const startFrame = Math.round(action.start * fps);
    const durationInFrames = Math.round((action.end - action.start) * fps);
    if (durationInFrames < 1) return;
    saveGeometry.mutate({ itemId: action.id, startFrame, durationInFrames });
  }
}

/** Kdenlive-style clip waveform: peaks decoded at upload, drawn per item. */
function Waveform({
  peaks,
  fps,
  info,
}: {
  peaks: number[];
  fps: number;
  info: {
    trimStartFrame: number;
    durationInFrames: number;
    assetDurationMs: number | null;
  };
}) {
  // Slice the peak window that matches this item's trim and duration.
  const peaksPerSecond = 25;
  const startSec = info.trimStartFrame / fps;
  const endSec =
    info.assetDurationMs != null && info.assetDurationMs > 0
      ? Math.min((info.trimStartFrame + info.durationInFrames) / fps, info.assetDurationMs / 1000)
      : (info.trimStartFrame + info.durationInFrames) / fps;
  const from = Math.max(0, Math.floor(startSec * peaksPerSecond));
  const to = Math.min(peaks.length, Math.max(from + 1, Math.ceil(endSec * peaksPerSecond)));
  const window = peaks.slice(from, to);
  if (window.length === 0) return null;
  return (
    <svg
      className='pointer-events-none absolute inset-0 h-full w-full opacity-80'
      viewBox={`0 0 ${window.length} 2`}
      preserveAspectRatio='none'
      aria-hidden='true'
    >
      {window.map((peak, index) => (
        <rect
          key={index}
          x={index + 0.15}
          y={1 - Math.max(0.02, peak)}
          width={0.7}
          height={Math.max(0.02, peak) * 2}
          fill='rgb(52 211 153)'
        />
      ))}
    </svg>
  );
}
