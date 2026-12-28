'use client';

import { create } from 'zustand';

/**
 * Client UI state only: playhead, zoom and selection. Anything from the
 * server lives in TanStack Query — never copy query data into the store.
 */
interface TimelineState {
  activeSceneId: string | null;
  playheadFrame: number;
  zoom: number;
  selectedItemId: string | null;
  /** Master volume of the audio mixer (0..1.5), applied to the preview. */
  masterVolume: number;
  masterMuted: boolean;
  /** The scene currently dragged from the rail onto a track (remix). */
  draggedScene: { sceneId: string; title: string; durationSeconds: number } | null;
  setActiveScene: (sceneId: string | null) => void;
  setPlayhead: (frame: number) => void;
  setZoom: (zoom: number) => void;
  select: (itemId: string | null) => void;
  setMasterVolume: (volume: number) => void;
  setMasterMuted: (muted: boolean) => void;
  setDraggedScene: (
    scene: { sceneId: string; title: string; durationSeconds: number } | null,
  ) => void;
}

export const useTimelineStore = create<TimelineState>()((set) => ({
  activeSceneId: null,
  playheadFrame: 0,
  zoom: 1,
  selectedItemId: null,
  masterVolume: 1,
  masterMuted: false,
  draggedScene: null,
  setActiveScene: (sceneId) =>
    set({ activeSceneId: sceneId, playheadFrame: 0, selectedItemId: null }),
  setPlayhead: (frame) => set({ playheadFrame: Math.max(0, Math.round(frame)) }),
  setZoom: (zoom) => set({ zoom: Math.min(8, Math.max(0.25, zoom)) }),
  select: (itemId) => set({ selectedItemId: itemId }),
  setMasterVolume: (volume) => set({ masterVolume: volume, masterMuted: false }),
  setMasterMuted: (muted) => set({ masterMuted: muted }),
  setDraggedScene: (scene) => set({ draggedScene: scene }),
}));
