'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  ArrowRightLeft,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock,
  FileCode,
  FileText,
  FolderPlus,
  FolderTree,
  Image as ImageIcon,
  ListChecks,
  Loader2,
  PencilLine,
  ScanSearch,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from '@/shared/ui/button';
import { cn } from '@/shared/utils';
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

/* --------------------------------------------------------------------------
 * Event → chat-entry translation.
 *
 * The raw job-event stream is turned into the entries a Copilot-style chat
 * renders: job cards, collapsible "thinking" narration, "editing file"
 * actions and milestone rows — never raw log lines.
 * ------------------------------------------------------------------------ */

export type ActivityEntry =
  | {
      kind: 'job';
      id: string;
      jobId: string;
      jobKind: string;
      label: string;
      state: 'queued' | 'active' | 'ok' | 'error';
      at: number;
    }
  | {
      kind: 'thinking';
      id: string;
      jobId: string;
      paragraphs: string[];
      startAt: number;
      endAt: number | null;
      active: boolean;
    }
  | {
      kind: 'action';
      id: string;
      jobId: string;
      tool: string;
      verb: string;
      path?: string;
      pattern?: string;
      from?: string;
      to?: string;
      error?: string;
      at: number;
    }
  | {
      kind: 'milestone';
      id: string;
      jobId: string;
      label: string;
      detail?: string;
      state: 'active' | 'ok' | 'error';
      at: number;
    }
  | {
      /** Verbose-only raw log line (worker, commands, status, AI tools). */
      kind: 'log';
      id: string;
      jobId: string;
      category: 'worker' | 'command' | 'status' | 'ai';
      text: string;
      detail?: string;
      state?: 'ok' | 'error';
      at: number;
    };

const JOB_LABELS: Record<string, string> = {
  agent: 'Generating clip',
  autopilot: 'Planning scenes',
  render: 'Rendering video',
  preview: 'Building preview',
  audio: 'Generating audio',
};

/** Reads the file-relevant args of a tool event, parsing legacy JSON input. */
const toolArgs = (event: OperationalEvent): Record<string, string> => {
  const args: Record<string, string> = {};
  for (const key of ['path', 'pattern', 'from', 'to'] as const) {
    const value = event[key];
    if (typeof value === 'string' && value.length > 0) args[key] = value;
  }
  if (Object.keys(args).length === 0 && typeof event.input === 'string') {
    // Older events only kept the stringified input.
    try {
      const parsed = JSON.parse(event.input) as Record<string, unknown>;
      for (const key of ['path', 'pattern', 'from', 'to'] as const) {
        if (typeof parsed[key] === 'string' && args[key] === undefined) {
          args[key] = parsed[key] as string;
        }
      }
    } catch {
      // Not JSON (or truncated): ignore.
    }
  }
  return args;
};

const TOOL_NARRATION: Record<string, { verb: string }> = {
  write_file: { verb: 'Edited' },
  edit_file: { verb: 'Edited' },
  read_file: { verb: 'Read' },
  list_files: { verb: 'Listed the scene files' },
  search_files: { verb: 'Searched' },
  create_directory: { verb: 'Created folder' },
  move_path: { verb: 'Moved' },
  delete_path: { verb: 'Deleted' },
  get_scene_context: { verb: 'Reviewed the scene context' },
  typecheck_scene: { verb: 'Typechecked the scene' },
  render_still: { verb: 'Rendered a preview frame' },
};

const asTime = (event: OperationalEvent): number =>
  Number.isNaN(new Date(event.occurredAt).getTime()) ? 0 : new Date(event.occurredAt).getTime();

const stringOrUndefined = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

/**
 * Groups the flat event stream into chat entries. Consecutive
 * `agent-message` events become one thinking block; tool calls become
 * "editing file" actions; everything else becomes a labeled milestone.
 * With `{ verbose: true }` the raw system log is interleaved too (worker
 * lifecycle, timed commands, status transitions, tool inputs).
 */
export const buildActivityEntries = (
  events: OperationalEvent[],
  options?: { verbose?: boolean },
): ActivityEntry[] => {
  const verbose = options?.verbose === true;
  const entries: ActivityEntry[] = [];
  const jobState = new Map<string, 'queued' | 'active' | 'ok' | 'error'>();
  /** One job card per job: created on its first status, then updated in place. */
  const jobCards = new Map<string, Extract<ActivityEntry, { kind: 'job' }>>();
  let thinking: Extract<ActivityEntry, { kind: 'thinking' }> | null = null;

  const closeThinking = (endAt: number): void => {
    if (thinking) {
      thinking.endAt = endAt;
      thinking = null;
    }
  };

  const push = (entry: ActivityEntry): void => {
    entries.push(entry);
  };

  /** A raw log line, only collected for the verbose feed. */
  const log = (
    event: OperationalEvent,
    category: Extract<ActivityEntry, { kind: 'log' }>['category'],
    text: string,
    detail?: string,
    state?: 'ok' | 'error',
  ): void => {
    if (!verbose) return;
    push({
      kind: 'log',
      id: `log-${event.jobId}-${entries.length}`,
      jobId: event.jobId,
      category,
      text,
      detail,
      state,
      at: asTime(event),
    });
  };

  const formatDuration = (ms: unknown): string =>
    typeof ms === 'number'
      ? ms >= 1000
        ? `${(ms / 1000).toFixed(1)}s`
        : `${Math.max(1, Math.round(ms))}ms`
      : '?';

  for (const event of events) {
    const at = asTime(event);
    const jobId = event.jobId;
    const jobKind = event.jobKind;

    switch (event.type) {
      case 'worker-start': {
        closeThinking(at);
        log(
          event,
          'worker',
          `claimed ${String(event.kind ?? jobKind)} job · attempt ${String(event.attempt ?? '?')}/${String(event.maxAttempts ?? '?')}`,
        );
        break;
      }

      case 'worker-finish': {
        closeThinking(at);
        const status = String(event.status ?? 'unknown');
        log(
          event,
          'worker',
          `finished ${String(event.kind ?? jobKind)} job · ${status} · ${formatDuration(event.durationMs)}`,
          undefined,
          status === 'succeeded' ? 'ok' : 'error',
        );
        break;
      }

      case 'command': {
        closeThinking(at);
        const ok = event.ok !== false;
        log(
          event,
          'command',
          `${String(event.command ?? 'command')} · ${formatDuration(event.durationMs)}`,
          stringOrUndefined(event.error),
          ok ? 'ok' : 'error',
        );
        break;
      }

      case 'build-repair':
      case 'render-repair': {
        closeThinking(at);
        push({
          kind: 'milestone',
          id: `br-${jobId}-${entries.length}`,
          jobId,
          label: stringOrUndefined(event.message) ?? 'Repairing the build and retrying.',
          state: 'active',
          at,
        });
        break;
      }
      case 'agent-message': {
        const message = stringOrUndefined(event.message);
        if (!message) break;
        if (!thinking) {
          thinking = {
            kind: 'thinking',
            id: `think-${jobId}-${entries.length}`,
            jobId,
            paragraphs: [],
            startAt: at,
            endAt: null,
            active: false,
          };
          push(thinking);
        }
        thinking.paragraphs.push(message);
        break;
      }

      case 'agent-tool': {
        closeThinking(at);
        const tool = stringOrUndefined(event.tool) ?? 'tool';
        const args = toolArgs(event);
        const narration = TOOL_NARRATION[tool] ?? { verb: tool.replace(/_/g, ' ') };
        push({
          kind: 'action',
          id: `act-${jobId}-${entries.length}`,
          jobId,
          tool,
          verb: narration.verb,
          path: args.path,
          pattern: args.pattern,
          from: args.from,
          to: args.to,
          error: stringOrUndefined(event.error),
          at,
        });
        if (verbose) {
          log(
            event,
            'ai',
            `tool ▸ ${tool}`,
            typeof event.input === 'string' ? event.input : undefined,
            stringOrUndefined(event.error) === undefined ? undefined : 'error',
          );
        }
        break;
      }

      case 'repair-attempt': {
        closeThinking(at);
        const attempt = Number(event.attempt ?? 1);
        push({
          kind: 'milestone',
          id: `rep-${jobId}-${entries.length}`,
          jobId,
          label:
            attempt > 1
              ? `Fixing previous errors · attempt ${attempt} of ${String(event.max ?? '?')}`
              : 'Getting started',
          state: attempt > 1 ? 'error' : 'active',
          at,
        });
        break;
      }

      case 'requeued': {
        closeThinking(at);
        push({
          kind: 'milestone',
          id: `req-${jobId}-${entries.length}`,
          jobId,
          label: `Failed — retrying · attempt ${String(event.attempt ?? '?')} of ${String(event.maxAttempts ?? '?')}`,
          detail: stringOrUndefined(event.reason),
          state: 'active',
          at,
        });
        break;
      }

      case 'poison-pill': {
        closeThinking(at);
        push({
          kind: 'milestone',
          id: `pp-${jobId}-${entries.length}`,
          jobId,
          label: 'Poison pill · quarantined after repeated failures',
          detail: stringOrUndefined(event.error),
          state: 'error',
          at,
        });
        break;
      }

      case 'typecheck': {
        closeThinking(at);
        const ok = event.ok === true;
        const errors = Array.isArray(event.errors) ? event.errors : [];
        push({
          kind: 'milestone',
          id: `tc-${jobId}-${entries.length}`,
          jobId,
          label: ok ? 'Typecheck passed' : `Typecheck failed · ${errors.length} error(s)`,
          // Every error, verbatim — the model gets all of them in its repair
          // feedback, so the user must be able to see all of them too.
          detail: ok
            ? undefined
            : errors
                .map((error) => {
                  const e = error as { file?: unknown; line?: unknown; message?: unknown };
                  return `${String(e.file ?? '')}:${String(e.line ?? '?')} ${String(e.message ?? '')}`;
                })
                .join('\n'),
          state: ok ? 'ok' : 'error',
          at,
        });
        break;
      }

      case 'status': {
        closeThinking(at);
        const status = stringOrUndefined(event.status) ?? '';
        if (status === 'queued' || status === 'running' || status === 'succeeded') {
          jobState.set(
            jobId,
            status === 'queued' ? 'queued' : status === 'running' ? 'active' : 'ok',
          );
        } else {
          jobState.set(jobId, 'error'); // failed and cancelled
        }
        const label =
          status === 'running'
            ? `${JOB_LABELS[jobKind] ?? 'Working'}${event.runtime ? ` · ${String(event.runtime)}` : ''}`
            : status === 'queued'
              ? 'Queued'
              : status === 'succeeded'
                ? 'Done'
                : status === 'cancelled'
                  ? 'Cancelled'
                  : `Failed: ${stringOrUndefined(event.error) ?? 'unknown error'}`;
        // One job card per job: the card appears at its first status event
        // and is updated in place afterwards — an earlier "running" card
        // must never keep spinning next to the finished one.
        const existing = jobCards.get(jobId);
        if (existing) {
          existing.label = label;
          existing.state = jobState.get(jobId) ?? 'active';
          existing.at = at;
        } else {
          const card: Extract<ActivityEntry, { kind: 'job' }> = {
            kind: 'job',
            id: `job-${jobId}`,
            jobId,
            jobKind,
            label,
            state: jobState.get(jobId) ?? 'active',
            at,
          };
          jobCards.set(jobId, card);
          push(card);
        }
        log(
          event,
          'status',
          `status ▸ ${status}${event.attempt ? ` (attempt ${String(event.attempt)}${event.maxAttempts ? `/${String(event.maxAttempts)}` : ''})` : ''}${event.runtime ? ` · ${String(event.runtime)}` : ''}`,
          stringOrUndefined(event.error),
          status === 'succeeded'
            ? 'ok'
            : status === 'running' || status === 'queued'
              ? undefined
              : 'error',
        );
        break;
      }

      case 'autopilot-status':
      case 'autopilot-plan':
      case 'autopilot-scene':
      case 'autopilot-final':
      case 'autopilot-done': {
        closeThinking(at);
        push({
          kind: 'milestone',
          id: `ap-${entries.length}`,
          jobId,
          label: stringOrUndefined(event.message) ?? event.type,
          // The final cut is the run's payoff — mark it done, not pending.
          state:
            event.type === 'autopilot-final' || event.type === 'autopilot-done' ? 'ok' : 'active',
          at,
        });
        break;
      }

      case 'autopilot-scene-failed':
      case 'item-failed': {
        closeThinking(at);
        push({
          kind: 'milestone',
          id: `apf-${entries.length}`,
          jobId,
          label:
            stringOrUndefined(event.message) ??
            `Item failed: ${stringOrUndefined(event.error) ?? 'unknown error'}`,
          state: 'error',
          at,
        });
        break;
      }

      case 'build':
      case 'build-progress':
      case 'build-complete': {
        closeThinking(at);
        push({
          kind: 'milestone',
          id: `build-${jobId}-${entries.length}`,
          jobId,
          label: stringOrUndefined(event.message) ?? 'Building preview bundle.',
          state: event.type === 'build-complete' ? 'ok' : 'active',
          at,
        });
        break;
      }

      case 'render-start': {
        closeThinking(at);
        push({
          kind: 'milestone',
          id: `rs-${entries.length}`,
          jobId,
          label: stringOrUndefined(event.message) ?? 'Rendering',
          state: 'active',
          at,
        });
        break;
      }

      case 'render-progress': {
        closeThinking(at);
        push({
          kind: 'milestone',
          id: `rp-${jobId}-${String(event.value ?? 0)}`,
          jobId,
          label: `Rendering · ${String(event.value ?? 0)}%`,
          state: 'active',
          at,
        });
        break;
      }

      case 'render-done': {
        closeThinking(at);
        push({
          kind: 'milestone',
          id: `rd-${entries.length}`,
          jobId,
          label: `Render complete${event.fileName ? ` · ${String(event.fileName)}` : ''}`,
          state: 'ok',
          at,
        });
        break;
      }

      case 'audio-generated': {
        closeThinking(at);
        push({
          kind: 'milestone',
          id: `au-${entries.length}`,
          jobId,
          label: 'Audio generated',
          state: 'ok',
          at,
        });
        break;
      }

      case 'still-error':
      case 'agent-error': {
        closeThinking(at);
        push({
          kind: 'milestone',
          id: `err-${entries.length}`,
          jobId,
          label:
            event.type === 'still-error'
              ? `Preview render failed: ${stringOrUndefined(event.error) ?? 'unknown error'}`
              : `Generation error: ${stringOrUndefined(event.error) ?? 'unknown error'}`,
          state: 'error',
          at,
        });
        break;
      }

      case 'validation-warning': {
        closeThinking(at);
        push({
          kind: 'milestone',
          id: `vw-${entries.length}`,
          jobId,
          label: stringOrUndefined(event.message) ?? 'Validation skipped (limited storage).',
          state: 'ok',
          at,
        });
        break;
      }

      case 'activity-error': {
        closeThinking(at);
        push({
          kind: 'milestone',
          id: `ae-${entries.length}`,
          jobId,
          label: stringOrUndefined(event.message) ?? 'Activity stream hiccup; retrying…',
          state: 'error',
          at,
        });
        break;
      }

      default:
        break; // 'eos' and anything unknown stays out of the chat.
    }
  }

  // A thinking block is "live" while its job still runs and nothing has
  // happened since — that is what shows the shimmering "Thinking…" header.
  const activeJobs = new Set(
    [...jobState.entries()].filter(([, state]) => state === 'active').map(([id]) => id),
  );
  for (const entry of entries) {
    if (entry.kind === 'thinking') {
      entry.active = entry.endAt === null && activeJobs.has(entry.jobId);
    }
  }

  // Consistency pass: when a job reached a terminal state, nothing of that
  // job may keep spinning. "Getting started", "Failed — retrying" or build
  // milestones of a finished job resolve to its final outcome, so the feed
  // never shows a spinner for work that is done.
  for (const entry of entries) {
    if (entry.kind !== 'milestone' || entry.state !== 'active') continue;
    const state = jobState.get(entry.jobId);
    if (state === 'ok' || state === 'error') entry.state = state;
  }

  // Collapse consecutive progress milestones into the latest one.
  return entries.filter((entry, index) => {
    if (
      entry.kind !== 'milestone' ||
      (!entry.label.startsWith('Rendering · ') && !entry.label.startsWith('Bundling module '))
    ) {
      return true;
    }
    const next = entries[index + 1];
    return !(
      next?.kind === 'milestone' &&
      (next.label.startsWith('Rendering · ') || next.label.startsWith('Bundling module '))
    );
  });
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

/* --------------------------------------------------------------------------
 * Small presentation helpers.
 * ------------------------------------------------------------------------ */

const formatThinkingDuration = (ms: number): string => {
  const totalSeconds = Math.max(1, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
};

const splitPath = (path: string): { directory: string; fileName: string } => {
  const index = path.lastIndexOf('/');
  return index === -1
    ? { directory: '', fileName: path }
    : { directory: path.slice(0, index + 1), fileName: path.slice(index + 1) };
};

const ACTION_ICON: Record<string, typeof PencilLine> = {
  write_file: PencilLine,
  edit_file: PencilLine,
  read_file: FileText,
  list_files: FolderTree,
  search_files: Search,
  create_directory: FolderPlus,
  move_path: ArrowRightLeft,
  delete_path: Trash2,
  get_scene_context: ScanSearch,
  typecheck_scene: ListChecks,
  render_still: ImageIcon,
};

function FileChip({ path }: { path: string }) {
  const { directory, fileName } = splitPath(path);
  return (
    <code
      className='inline-flex max-w-full items-baseline gap-0 rounded border border-border bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] leading-4'
      title={path}
    >
      {directory ? <span className='text-muted-foreground'>{directory}</span> : null}
      <span className='font-semibold text-foreground'>{fileName}</span>
    </code>
  );
}

function ThinkingBlock({
  entry,
  expanded,
  onToggle,
}: {
  entry: Extract<ActivityEntry, { kind: 'thinking' }>;
  expanded: boolean;
  onToggle: () => void;
}) {
  const chevron = expanded ? (
    <ChevronDown className='h-3.5 w-3.5' />
  ) : (
    <ChevronRight className='h-3.5 w-3.5' />
  );
  return (
    <div className='rounded-lg border border-border/60 bg-muted/20'>
      <button
        type='button'
        onClick={onToggle}
        className='flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[11px] text-muted-foreground transition-colors hover:text-foreground'
        aria-expanded={expanded}
      >
        {chevron}
        {entry.active ? (
          <>
            <span className='font-medium italic'>Thinking</span>
            <span className='flex items-center gap-0.5 pl-1' aria-hidden>
              <span className='h-1 w-1 animate-pulse rounded-full bg-primary [animation-delay:0ms]' />
              <span className='h-1 w-1 animate-pulse rounded-full bg-primary [animation-delay:200ms]' />
              <span className='h-1 w-1 animate-pulse rounded-full bg-primary [animation-delay:400ms]' />
            </span>
          </>
        ) : (
          <span className='font-medium italic'>
            Thought for{' '}
            {formatThinkingDuration((entry.endAt ?? entry.startAt + 1000) - entry.startAt)}
          </span>
        )}
      </button>
      {expanded ? (
        <div className='space-y-2 px-3 pb-2.5 pt-0.5'>
          {entry.paragraphs.map((paragraph, index) => (
            <p
              key={index}
              className='whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground'
            >
              {paragraph}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ActionRow({ entry }: { entry: Extract<ActivityEntry, { kind: 'action' }> }) {
  const Icon = ACTION_ICON[entry.tool] ?? FileCode;
  const failed = entry.error !== undefined;
  return (
    <div className='flex items-start gap-2 px-0.5 text-xs'>
      <Icon
        className={cn(
          'mt-0.5 h-3.5 w-3.5 shrink-0',
          failed ? 'text-destructive' : 'text-muted-foreground',
        )}
      />
      <div className='min-w-0 flex-1 space-y-1'>
        <div className='flex flex-wrap items-center gap-1.5'>
          <span className={cn('font-medium', failed ? 'text-destructive' : 'text-foreground/90')}>
            {entry.verb}
          </span>
          {entry.path ? <FileChip path={entry.path} /> : null}
          {entry.pattern !== undefined ? (
            <code className='rounded border border-border bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground'>
              “{entry.pattern}”
            </code>
          ) : null}
          {entry.from !== undefined && entry.to !== undefined ? (
            <span className='flex flex-wrap items-center gap-1'>
              <FileChip path={entry.from} />
              <ArrowRightLeft className='h-3 w-3 text-muted-foreground' />
              <FileChip path={entry.to} />
            </span>
          ) : null}
        </div>
        {failed ? (
          <p className='whitespace-pre-wrap font-mono text-[10px] text-destructive/90'>
            {entry.error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function LogRow({ entry }: { entry: Extract<ActivityEntry, { kind: 'log' }> }) {
  return (
    <div className='flex items-start gap-2 px-0.5'>
      <Terminal
        className={cn(
          'mt-0.5 h-3 w-3 shrink-0',
          entry.state === 'ok'
            ? 'text-emerald-600'
            : entry.state === 'error'
              ? 'text-destructive'
              : 'text-muted-foreground/70',
        )}
      />
      <div className='min-w-0 flex-1'>
        <p
          className={cn(
            'font-mono text-[10px] leading-4',
            entry.state === 'error'
              ? 'text-destructive/90'
              : entry.state === 'ok'
                ? 'text-foreground/70'
                : 'text-muted-foreground/80',
          )}
        >
          <span className='mr-1 select-none uppercase tracking-wide opacity-60'>
            {entry.category}
          </span>
          {entry.text}
        </p>
        {entry.detail ? (
          <pre className='mt-0.5 max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-border/70 bg-muted/40 p-1 font-mono text-[10px] leading-4 text-muted-foreground'>
            {entry.detail}
          </pre>
        ) : null}
      </div>
    </div>
  );
}

function MilestoneRow({ entry }: { entry: Extract<ActivityEntry, { kind: 'milestone' }> }) {
  return (
    <div className='flex items-start gap-2 px-0.5 text-xs'>
      {entry.state === 'active' ? (
        <Loader2 className='mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-primary' />
      ) : entry.state === 'ok' ? (
        <Check className='mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600' />
      ) : (
        <CircleAlert className='mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive' />
      )}
      <div className='min-w-0 flex-1'>
        <p
          className={cn(
            'leading-5',
            entry.state === 'error' ? 'text-destructive' : 'text-foreground/90',
          )}
        >
          {entry.label}
        </p>
        {entry.detail ? (
          <pre className='mt-1 whitespace-pre-wrap rounded border border-border/70 bg-muted/40 p-1.5 font-mono text-[10px] leading-4 text-destructive/90'>
            {entry.detail}
          </pre>
        ) : null}
      </div>
    </div>
  );
}

function JobRow({ entry }: { entry: Extract<ActivityEntry, { kind: 'job' }> }) {
  return (
    <div className='flex items-center gap-2 rounded-lg border border-border/70 bg-card px-2.5 py-2 text-xs'>
      <div
        className={cn(
          'flex h-6 w-6 shrink-0 items-center justify-center rounded-full',
          entry.state === 'error'
            ? 'bg-destructive/10 text-destructive'
            : 'bg-primary/10 text-primary',
        )}
      >
        {entry.state === 'active' ? (
          <Loader2 className='h-3.5 w-3.5 animate-spin' />
        ) : entry.state === 'queued' ? (
          <Clock className='h-3.5 w-3.5' />
        ) : entry.state === 'ok' ? (
          <Bot className='h-3.5 w-3.5' />
        ) : (
          <X className='h-3.5 w-3.5' />
        )}
      </div>
      <div className='min-w-0 flex-1'>
        {/* Full text, wrapped — never ellipsized: a truncated error message
            ("The required item component s…") hides exactly what the user
            needs to read. */}
        <p className='break-words font-medium text-foreground'>{entry.label}</p>
        <p className='font-mono text-[10px] text-muted-foreground'>
          {entry.jobKind} · {entry.jobId.slice(0, 8)}
        </p>
      </div>
      <time className='shrink-0 text-[10px] text-muted-foreground'>
        {new Date(entry.at).toLocaleTimeString()}
      </time>
    </div>
  );
}

/* --------------------------------------------------------------------------
 * The panel.
 * ------------------------------------------------------------------------ */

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
  const [verbose, setVerbose] = useState(false);
  const [events, setEvents] = useState<OperationalEvent[]>([]);
  const [expandedThinking, setExpandedThinking] = useState<Set<string>>(new Set());
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [connection, setConnection] = useState<'connecting' | 'live' | 'reconnecting'>(
    'connecting',
  );
  const streamRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  const { data: sceneData } = useQuery({
    // Same key family as the timeline/preview (`['scene', sceneId]`): one
    // cache entry, invalidated together by useProjectSync.
    queryKey: ['scene', sceneId],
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
        setEvents((current) => {
          // better-sse replays by Last-Event-ID; still guard against dupes.
          if (
            current.length > 0 &&
            current[current.length - 1]?.jobId === event.jobId &&
            current[current.length - 1]?.occurredAt === event.occurredAt &&
            current[current.length - 1]?.type === event.type
          ) {
            return current;
          }
          return [...current.slice(-399), event];
        });
      } catch {
        // Ignore invalid event frames; EventSource will reconnect if needed.
      }
    };
    return () => source.close();
  }, [projectId]);

  const visibleEvents = events.filter((event) =>
    eventMatchesScope(event, scope, sceneId ?? '', trackItemIds, selectedItemId),
  );
  const entries = useMemo(
    () => buildActivityEntries(visibleEvents, { verbose }),
    [visibleEvents, verbose],
  );
  // A job counts as active only in its latest job entry — earlier rows of
  // the same job legitimately stay in their historic state.
  const lastJobState = useMemo(() => {
    const states = new Map<string, 'queued' | 'active' | 'ok' | 'error'>();
    for (const entry of entries) {
      if (entry.kind === 'job') states.set(entry.jobId, entry.state);
    }
    return states;
  }, [entries]);
  const anyJobActive = [...lastJobState.values()].some((state) => state === 'active');

  // Keep the newest entries in view while the user stays scrolled to the
  // bottom (chat behaviour); stop following when they scroll up to read.
  useEffect(() => {
    if (pinnedRef.current && streamRef.current) {
      streamRef.current.scrollTop = streamRef.current.scrollHeight;
    }
  }, [entries.length, anyJobActive]);

  const onStreamScroll = (): void => {
    const element = streamRef.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    pinnedRef.current = distance < 60;
    if (pinnedRef.current !== pinnedToBottom) setPinnedToBottom(pinnedRef.current);
  };

  const toggleThinking = (id: string): void => {
    setExpandedThinking((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const isThinkingExpanded = (entry: Extract<ActivityEntry, { kind: 'thinking' }>): boolean =>
    entry.active || expandedThinking.has(entry.id);

  return (
    <aside className='fixed inset-y-0 right-0 z-50 flex w-full max-w-xl flex-col border-l border-border bg-background shadow-2xl'>
      <header className='flex items-center justify-between border-b border-border px-4 py-3'>
        <div className='flex items-center gap-2'>
          <Activity className='h-4 w-4 text-primary' />
          <div>
            <h2 className='text-sm font-semibold'>Orchestrator activity</h2>
            <p className='text-[11px] text-muted-foreground'>
              {connection === 'live'
                ? 'Live — thinking and editing as it happens'
                : connection === 'connecting'
                  ? 'Connecting…'
                  : 'Reconnecting…'}
            </p>
          </div>
        </div>
        <div className='flex items-center gap-1'>
          <Button
            variant={verbose ? 'secondary' : 'ghost'}
            size='sm'
            aria-pressed={verbose}
            title='Show the verbose system log: worker lifecycle, timed commands, status transitions and raw tool inputs'
            onClick={() => setVerbose((current) => !current)}
          >
            <Terminal className='h-3.5 w-3.5' />
            Verbose
          </Button>
          <Button variant='ghost' size='icon' aria-label='Close activity' onClick={onClose}>
            <X />
          </Button>
        </div>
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

      <div
        ref={streamRef}
        onScroll={onStreamScroll}
        className='min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3'
        aria-live='polite'
        aria-label='Orchestrator activity stream'
      >
        {entries.length === 0 ? (
          <div className='flex h-full flex-col items-center justify-center gap-2 text-center'>
            <Bot className='h-8 w-8 text-muted-foreground/50' />
            <p className='max-w-64 text-sm text-muted-foreground'>
              No activity yet. Kick off a generation — the orchestrator will think out loud and show
              every file it edits right here.
            </p>
          </div>
        ) : (
          <>
            {entries.map((entry) => {
              if (entry.kind === 'job') return <JobRow key={entry.id} entry={entry} />;
              if (entry.kind === 'thinking')
                return (
                  <ThinkingBlock
                    key={entry.id}
                    entry={entry}
                    expanded={isThinkingExpanded(entry)}
                    onToggle={() => toggleThinking(entry.id)}
                  />
                );
              if (entry.kind === 'action') return <ActionRow key={entry.id} entry={entry} />;
              if (entry.kind === 'log') return <LogRow key={entry.id} entry={entry} />;
              return <MilestoneRow key={entry.id} entry={entry} />;
            })}
            {anyJobActive && pinnedToBottom ? (
              <div className='flex items-center gap-2 px-0.5 text-xs text-muted-foreground'>
                <span className='flex items-center gap-0.5' aria-hidden>
                  <span className='h-1 w-1 animate-pulse rounded-full bg-primary [animation-delay:0ms]' />
                  <span className='h-1 w-1 animate-pulse rounded-full bg-primary [animation-delay:200ms]' />
                  <span className='h-1 w-1 animate-pulse rounded-full bg-primary [animation-delay:400ms]' />
                </span>
                <span className='italic'>Working…</span>
              </div>
            ) : null}
          </>
        )}
        {!pinnedToBottom && entries.length > 0 ? (
          <button
            type='button'
            onClick={() => {
              pinnedRef.current = true;
              setPinnedToBottom(true);
              if (streamRef.current) streamRef.current.scrollTop = streamRef.current.scrollHeight;
            }}
            className='sticky bottom-2 mx-auto flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1.5 text-[11px] font-medium shadow-md'
          >
            <ChevronDown className='h-3 w-3' /> Jump to latest
          </button>
        ) : null}
      </div>
    </aside>
  );
}
