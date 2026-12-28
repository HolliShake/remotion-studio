'use client';

import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';

type ProjectStreamEvent = {
  type: string;
  status?: string;
  jobId: string;
  jobKind: string;
  sceneId?: string | null;
  occurredAt: string;
  [key: string]: unknown;
};

/**
 * Matches every query a background job can change. Shared by the project
 * sync hook and the per-job stream in the prompt panel so both refresh the
 * same data after a generation finishes.
 */
export const studioDataPredicate = (query: { queryKey: readonly unknown[] }): boolean => {
  const root = query.queryKey[0];
  return (
    root === 'scenes' ||
    root === 'scene' ||
    root === 'scene-files' ||
    root === 'scene-file' ||
    root === 'assets'
  );
};

/**
 * Keeps the studio in sync with background jobs — no manual refreshes.
 *
 * The hook subscribes to the project's SSE event stream for the whole time
 * the studio is open (not just while the activity drawer is open) and, when
 * a job reaches a terminal state, invalidates every query the job may have
 * changed: scenes (Autopilot creates them), the timeline and prompt data of
 * every scene, scene files (the agent writes code) and assets (TTS audio).
 *
 * A finished preview build also nudges the preview panel to reload its
 * iframe through the `studio:preview-built` window event.
 */
export function useProjectSync(projectId: string): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    const source = new EventSource(`/api/projects/${projectId}/events`);
    source.onmessage = (message) => {
      let event: ProjectStreamEvent;
      try {
        event = JSON.parse(message.data) as ProjectStreamEvent;
      } catch {
        return; // ignore malformed frames; EventSource reconnects by itself
      }
      if (event.type !== 'status') return;
      const terminal =
        event.status === 'succeeded' || event.status === 'failed' || event.status === 'cancelled';
      if (!terminal) return;

      void queryClient.invalidateQueries({
        // Everything the studio shows is derived from these roots; active
        // mutations and open viewers refetch together with them.
        predicate: studioDataPredicate,
      });

      if (event.status === 'succeeded' && event.jobKind === 'preview' && event.sceneId) {
        window.dispatchEvent(new CustomEvent('studio:preview-built', { detail: event.sceneId }));
      }
    };
    return () => source.close();
  }, [projectId, queryClient]);
}
