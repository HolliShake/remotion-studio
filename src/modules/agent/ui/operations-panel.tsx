'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, CircleAlert, X } from 'lucide-react';
import { Button } from '@/shared/ui/button';
import { api } from '@/shared/api-client';
import { useTimelineStore } from '@/modules/timeline/ui/timeline-store';
import type { SceneTimelineDTO } from '@/modules/timeline/application/queries';

type ActivityScope = 'project' | 'scene' | 'track' | 'item';
export type OperationalEvent = {
  type: string;
  jobId: string;
  jobKind: string;
  sceneId: string | null;
  itemId: string | null;
  occurredAt: string;
  [key: string]: unknown;
};

export const describeOperationalEvent = (event: OperationalEvent): string | null => {
  switch (event.type) {
    case 'status':
      return `Job ${String(event.status)}${event.runtime ? ` · ${String(event.runtime)}` : ''}${event.error ? `: ${String(event.error)}` : ''}`;
    case 'autopilot-status':
    case 'autopilot-plan':
    case 'autopilot-scene':
    case 'autopilot-done':
      return typeof event.message === 'string' ? event.message : event.type;
    case 'agent-tool':
      return `Tool: ${String(event.tool)}`;
    case 'repair-attempt':
      return `Repair attempt ${String(event.attempt)} of ${String(event.max)}`;
    case 'typecheck':
      return event.ok === true
        ? 'Typecheck passed'
        : `Typecheck found ${Array.isArray(event.errors) ? event.errors.length : 'some'} issue(s)`;
    case 'still-error':
    case 'agent-error':
      return `${event.type === 'still-error' ? 'Preview render' : 'Agent'} error: ${String(event.error ?? 'Unknown error')}`;
    case 'build':
    case 'render-start':
      return typeof event.message === 'string' ? event.message : event.type;
    case 'render-progress':
      return `Render progress: ${String(event.value)}%`;
    case 'render-done':
      return `Render complete${event.fileName ? ` · ${String(event.fileName)}` : ''}`;
    case 'audio-generated':
      return 'Audio generated';
    case 'eos':
      return `Event stream closed (${String(event.status)})`;
    default:
      // Do not display model-authored messages here; this is an operational
      // trace, not private chain-of-thought or free-form model output.
      return null;
  }
};

export const eventMatchesScope = (
  event: OperationalEvent,
  scope: ActivityScope,
  sceneId: string,
  trackItemIds: Set<string>,
  selectedItemId: string | null,
): boolean => {
  if (scope === 'project') return true;
  if (scope === 'scene') return event.sceneId === sceneId;
  if (scope === 'track') return event.itemId !== null && trackItemIds.has(event.itemId);
  return selectedItemId !== null && event.itemId === selectedItemId;
};

export function OperationsPanel({
  projectId,
  sceneId,
  onClose,
}: {
  projectId: string;
  sceneId: string | null;
  onClose: () => void;
}) {
  const selectedItemId = useTimelineStore((state) => state.selectedItemId);
  const [scope, setScope] = useState<ActivityScope>('project');
  const [events, setEvents] = useState<OperationalEvent[]>([]);
  const [connection, setConnection] = useState<'connecting' | 'live' | 'reconnecting'>(
    'connecting',
  );

  const { data: sceneData } = useQuery({
    queryKey: ['scene', sceneId, 'activity'],
    queryFn: () => api.get<{ timeline: SceneTimelineDTO }>(`/api/scenes/${sceneId}`),
    enabled: sceneId !== null,
  });
  const selectedTrack = sceneData?.timeline.tracks.find((track) =>
    track.items.some((item) => item.id === selectedItemId),
  );
  const trackItemIds = useMemo(
    () => new Set(selectedTrack?.items.map((item) => item.id) ?? []),
    [selectedTrack],
  );

  useEffect(() => {
    const source = new EventSource(`/api/projects/${projectId}/events`);
    source.onopen = () => setConnection('live');
    source.onerror = () => setConnection('reconnecting');
    source.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as OperationalEvent;
        if (event.type === 'agent-message') return;
        setEvents((current) => [...current.slice(-199), event]);
      } catch {
        // Ignore invalid event frames; EventSource will reconnect if needed.
      }
    };
    return () => source.close();
  }, [projectId]);

  const visibleEvents = events.filter((event) =>
    eventMatchesScope(event, scope, sceneId ?? '', trackItemIds, selectedItemId),
  );

  return (
    <aside className='fixed inset-y-0 right-0 z-50 flex w-full max-w-xl flex-col border-l border-border bg-background shadow-2xl'>
      <header className='flex items-center justify-between border-b border-border px-4 py-3'>
        <div className='flex items-center gap-2'>
          <Activity className='h-4 w-4 text-primary' />
          <div>
            <h2 className='text-sm font-semibold'>Orchestrator activity</h2>
            <p className='text-[11px] text-muted-foreground'>
              {connection === 'live'
                ? 'Live operational events'
                : connection === 'connecting'
                  ? 'Connecting…'
                  : 'Reconnecting…'}
            </p>
          </div>
        </div>
        <Button variant='ghost' size='icon' aria-label='Close activity' onClick={onClose}>
          <X />
        </Button>
      </header>

      <nav className='flex gap-1 border-b border-border p-2' aria-label='Activity scope'>
        {(['project', 'scene', 'track', 'item'] as const).map((value) => (
          <Button
            key={value}
            size='sm'
            variant={scope === value ? 'secondary' : 'ghost'}
            disabled={
              (value === 'scene' && !sceneId) ||
              (value === 'track' && !selectedTrack) ||
              (value === 'item' && !selectedItemId)
            }
            onClick={() => setScope(value)}
          >
            {value === 'project'
              ? 'Project'
              : value === 'scene'
                ? 'Scene'
                : value === 'track'
                  ? 'Selected track'
                  : 'Selected item'}
          </Button>
        ))}
      </nav>

      <div className='min-h-0 flex-1 overflow-y-auto p-3'>
        {visibleEvents.length === 0 ? (
          <p className='py-8 text-center text-sm text-muted-foreground'>
            Waiting for job activity…
          </p>
        ) : (
          <ol className='space-y-2'>
            {visibleEvents
              .slice()
              .reverse()
              .map((event, index) => {
                const description = describeOperationalEvent(event);
                if (!description) return null;
                const failed =
                  event.type === 'agent-error' ||
                  event.type === 'still-error' ||
                  event.status === 'failed';
                return (
                  <li
                    key={`${event.jobId}-${event.occurredAt}-${index}`}
                    className='flex gap-2 rounded-md border border-border/70 bg-card/60 p-2.5 text-xs'
                  >
                    {failed ? (
                      <CircleAlert className='mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive' />
                    ) : (
                      <span className='mt-1 h-2 w-2 shrink-0 rounded-full bg-primary/70' />
                    )}
                    <div className='min-w-0 flex-1'>
                      <div className='flex flex-wrap items-center gap-x-2 gap-y-1'>
                        <span className='font-medium'>{description}</span>
                        <span className='font-mono text-[10px] text-muted-foreground'>
                          {event.jobKind} · {event.jobId.slice(0, 8)}
                        </span>
                      </div>
                      <time className='mt-1 block text-[10px] text-muted-foreground'>
                        {new Date(event.occurredAt).toLocaleTimeString()}
                      </time>
                    </div>
                  </li>
                );
              })}
          </ol>
        )}
      </div>
    </aside>
  );
}
