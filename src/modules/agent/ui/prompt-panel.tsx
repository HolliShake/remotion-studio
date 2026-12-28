'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EditorContent, useEditor, type Editor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Mention from '@tiptap/extension-mention';
import type { SuggestionProps, SuggestionKeyDownProps } from '@tiptap/suggestion';
import { toast } from 'sonner';
import { Loader2, Sparkles, Upload, Wand2, X } from 'lucide-react';
import { api } from '@/shared/api-client';
import { Button } from '@/shared/ui/button';
import { cn } from '@/shared/utils';
import { ITEM_EFFECTS, type EffectSpec } from '@/modules/effects/domain/effects-catalog';
import { MAX_ITEM_EFFECTS } from '@/modules/timeline/domain/track-item';
import type { SceneTimelineDTO } from '@/modules/timeline/application/queries';
import type { AssetDTO } from '@/modules/assets/domain/asset';
import { useTimelineStore } from '@/modules/timeline/ui/timeline-store';
import { studioDataPredicate } from '@/modules/projects/ui/use-project-sync';

/** prompt text `@[name](asset:<id>)` ⇄ tiptap mention nodes */
const mentionRegex = /@\[([^\]]+)\]\(asset:([0-9a-fA-F-]{36})\)/g;

const promptToContent = (prompt: string): JSONContent => {
  const { text, mentions } = tokenizePrompt(prompt);
  const content: JSONContent = { type: 'doc', content: [] };
  const paragraph: JSONContent = { type: 'paragraph', content: [] };
  let cursor = 0;
  for (const mention of mentions) {
    const before = text.slice(cursor, mention.start);
    if (before.length > 0) paragraph.content?.push({ type: 'text', text: before });
    paragraph.content?.push({
      type: 'mention',
      attrs: { id: mention.id, label: mention.label },
    });
    cursor = mention.end;
  }
  const rest = text.slice(cursor);
  if (rest.length > 0) paragraph.content?.push({ type: 'text', text: rest });
  if ((paragraph.content?.length ?? 0) > 0) content.content?.push(paragraph);
  return content;
};

const tokenizePrompt = (prompt: string) => {
  const text = prompt;
  const mentions: { label: string; id: string; start: number; end: number }[] = [];
  for (const match of prompt.matchAll(mentionRegex)) {
    if (match.index === undefined) continue;
    mentions.push({
      label: match[1] ?? 'asset',
      id: match[2] ?? '',
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return { text, mentions };
};

const contentToPrompt = (editor: Editor | null): string => {
  if (!editor) return '';
  const parts: string[] = [];
  editor.state.doc.forEach((node) => {
    node.forEach((child) => {
      if (child.type.name === 'mention') {
        parts.push(`@[${child.attrs.label}](asset:${child.attrs.id})`);
      } else if (child.isText && child.text) {
        parts.push(child.text);
      }
    });
    parts.push('\n');
  });
  return parts.join('').replace(/\n$/, '');
};

export function PromptPanel({ sceneId, projectId }: { sceneId: string; projectId: string }) {
  const queryClient = useQueryClient();
  const selectedItemId = useTimelineStore((s) => s.selectedItemId);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [events, setEvents] = useState<{ type: string; [key: string]: unknown }[]>([]);

  // A finished generation can change the timeline, scene files, scenes and
  // assets at once — refresh them together, not just this scene's timeline.
  const invalidateSceneData = useCallback(
    () => queryClient.invalidateQueries({ predicate: studioDataPredicate }),
    [queryClient],
  );

  const { data: sceneData } = useQuery({
    queryKey: ['scene', sceneId],
    queryFn: () => api.get<{ timeline: SceneTimelineDTO }>(`/api/scenes/${sceneId}`),
  });
  const { data: assetsData } = useQuery({
    queryKey: ['assets', projectId],
    queryFn: () => api.get<{ assets: AssetDTO[] }>(`/api/projects/${projectId}/assets`),
  });
  const assets = assetsData?.assets ?? [];

  const item = (() => {
    for (const track of sceneData?.timeline.tracks ?? []) {
      const found = track.items.find((i) => i.id === selectedItemId);
      if (found) return { item: found, track };
    }
    return null;
  })();

  const editor = useEditor(
    {
      immediatelyRender: false,
      extensions: [
        StarterKit.configure({ heading: false }),
        Mention.configure({
          HTMLAttributes: { class: 'mention' },
          suggestion: {
            items: ({ query }: { query: string }) =>
              assets
                .filter((asset) => asset.name.toLowerCase().includes(query.toLowerCase()))
                .slice(0, 8),
            render: () => ({
              onStart: (props: SuggestionProps<AssetDTO>) => {
                component.setProps(props);
              },
              onUpdate: (props: SuggestionProps<AssetDTO>) => {
                component.setProps(props);
              },
              onKeyDown: (props: SuggestionKeyDownProps) => component.onKeyDown(props),
              onExit: () => {
                component.destroy();
              },
            }),
          },
        }),
      ],
      content: item ? promptToContent(item.item.prompt ?? '') : { type: 'doc', content: [] },
    },
    [selectedItemId],
  );

  const uploadInputRef = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const result = await api.upload<{ assetId: string }>(
        `/api/projects/${projectId}/assets`,
        file,
      );
      await queryClient.invalidateQueries({ queryKey: ['assets', projectId] });
      return result;
    },
    onSuccess: (result) => {
      toast.success('Asset uploaded. Type @ to mention it in the prompt.');
      const asset = assets.find((a) => a.id === result.assetId);
      if (asset && editor) {
        editor
          .chain()
          .focus()
          .insertContent([
            { type: 'mention', attrs: { id: asset.id, label: asset.name } },
            { type: 'text', text: ' ' },
          ])
          .run();
      }
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const savePrompt = useMutation({
    mutationFn: async (prompt: string) => {
      if (!item) throw new Error('No item selected.');
      await api.patch(`/api/items/${item.item.id}`, { prompt });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['scene', sceneId] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const generate = useMutation({
    mutationFn: async () => {
      if (!item) throw new Error('No item selected.');
      const prompt = editor ? contentToPrompt(editor) : item.item.prompt;
      await api.patch(`/api/items/${item.item.id}`, { prompt });
      return api.post<{ jobId: string }>(`/api/items/${item.item.id}/generate`);
    },
    onSuccess: (result) => {
      setActiveJobId(result.jobId);
      setEvents([]);
      toast.success('Generation queued.');
      void queryClient.invalidateQueries({ queryKey: ['scene', sceneId] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const saveEffects = useMutation({
    mutationFn: async (effects: string[]) => {
      if (!item) throw new Error('No item selected.');
      await api.patch(`/api/items/${item.item.id}`, { effects });
    },
    onSuccess: () => {
      toast.success('Effects saved.');
      void queryClient.invalidateQueries({ queryKey: ['scene', sceneId] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  // Server-sent events for the active generation job.
  useEffect(() => {
    if (!activeJobId) return;
    const source = new EventSource(`/api/jobs/${activeJobId}/events`);
    source.onmessage = (message) => {
      try {
        const data = JSON.parse(message.data) as { type: string; [key: string]: unknown };
        if (data.type === 'eos') {
          source.close();
          void invalidateSceneData();
        }
        setEvents((current) => [...current.slice(-7), data]);
      } catch {
        // ignore malformed frames
      }
    };
    source.onerror = () => {
      source.close();
      void invalidateSceneData();
    };
    return () => source.close();
  }, [activeJobId, invalidateSceneData]);

  if (!item) {
    return (
      <div className='flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground'>
        <Sparkles className='h-6 w-6 text-primary/70' />
        <p>Select an item on the timeline to edit its prompt.</p>
        <p className='text-xs'>Or add one with ＋ on a track.</p>
      </div>
    );
  }

  const status = item.item.status;
  const generating = status === 'generating';

  return (
    <div className='flex h-full flex-col'>
      <div className='flex items-center justify-between border-b border-border px-3 py-2'>
        <div className='flex items-center gap-2'>
          <span className='text-xs font-medium uppercase tracking-wide text-muted-foreground'>
            {item.track.type === 'audio' ? 'Audio item' : 'Video item'}
          </span>
          <span
            className={cn(
              'rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase',
              status === 'ready' && 'border-emerald-400/40 text-emerald-300',
              status === 'generating' && 'border-amber-400/40 text-amber-300',
              status === 'stale' && 'border-violet-400/40 text-violet-300',
              status === 'failed' && 'border-red-400/40 text-red-300',
              status === 'draft' && 'border-slate-400/40 text-slate-300',
            )}
          >
            {status}
          </span>
        </div>
        <div className='flex items-center gap-1'>
          <Button
            variant='ghost'
            size='icon'
            title='Delete item'
            aria-label='Delete item'
            onClick={async () => {
              await api.delete(`/api/items/${item.item.id}`);
              useTimelineStore.getState().select(null);
              void queryClient.invalidateQueries({ queryKey: ['scene', sceneId] });
            }}
          >
            <X />
          </Button>
        </div>
      </div>

      <div className='min-h-0 flex-1 overflow-y-auto p-3'>
        <label className='mb-1 block text-xs font-medium text-muted-foreground'>Prompt</label>
        <div className='min-h-24 rounded-lg border border-input bg-card p-2 text-sm [&_.mention]:rounded [&_.mention]:bg-primary/25 [&_.mention]:px-1 [&_.mention]:text-primary-foreground'>
          <EditorContent editor={editor} />
        </div>
        <p className='mt-1 text-[11px] text-muted-foreground'>
          Type <kbd className='rounded bg-muted px-1'>@</kbd> to mention an asset.
        </p>

        <div className='mt-3 flex items-center gap-2'>
          <Button
            size='sm'
            variant='outline'
            onClick={() => uploadInputRef.current?.click()}
            disabled={upload.isPending}
          >
            {upload.isPending ? <Loader2 className='animate-spin' /> : <Upload />}
            Upload asset
          </Button>
          <input
            ref={uploadInputRef}
            type='file'
            className='hidden'
            accept='.wav,.mp3,.m4a,.ogg,.png,.jpg,.jpeg,.webp,.gif,.mp4,.webm,.woff2'
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) upload.mutate(file);
              event.target.value = '';
            }}
          />
          <Button
            size='sm'
            variant='outline'
            disabled={savePrompt.isPending}
            onClick={() => editor && savePrompt.mutate(contentToPrompt(editor))}
          >
            Save prompt
          </Button>
        </div>

        {item.item.source === 'prompt' ? (
          <EffectsPicker
            selected={item.item.effects}
            audioTrack={item.track.type === 'audio'}
            disabled={saveEffects.isPending}
            onToggle={(next) => saveEffects.mutate(next)}
          />
        ) : null}

        {item.item.mentionedAssets.length > 0 ? (
          <div className='mt-3'>
            <p className='mb-1 text-xs font-medium text-muted-foreground'>Mentioned assets</p>
            <div className='flex flex-wrap gap-1'>
              {item.item.mentionedAssets.map((asset) => (
                <span
                  key={asset.id}
                  className='rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground'
                >
                  {asset.kind} · {asset.name}
                </span>
              ))}
            </div>
          </div>
        ) : null}

        {events.length > 0 ? (
          <div className='mt-4'>
            <p className='mb-1 text-xs font-medium text-muted-foreground'>Job activity</p>
            <ul className='space-y-1 font-mono text-[11px] text-muted-foreground'>
              {events.map((event, index) => (
                <li key={index} className='truncate'>
                  {describeEvent(event)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      <div className='border-t border-border p-3'>
        <Button
          className='w-full'
          disabled={generating || generate.isPending}
          onClick={() => generate.mutate()}
        >
          {generating || generate.isPending ? <Loader2 className='animate-spin' /> : <Sparkles />}
          {status === 'ready' || status === 'stale'
            ? 'Regenerate'
            : status === 'failed'
              ? 'Retry generation'
              : 'Generate'}
        </Button>
      </div>
    </div>
  );
}

const describeEvent = (event: { type: string; [key: string]: unknown }): string => {
  switch (event.type) {
    case 'status':
      return `status: ${String(event.status)}${event.runtime ? ` (${String(event.runtime)})` : ''}`;
    case 'repair-attempt':
      return `attempt ${String(event.attempt)}/${String(event.max)}`;
    case 'agent-message':
      return String(event.message).slice(0, 120);
    case 'agent-tool':
      return `tool: ${String(event.tool)}`;
    case 'typecheck':
      return event.ok === true ? 'typecheck: ok' : 'typecheck: errors';
    case 'render-progress':
      return `render: ${String(event.value)}%`;
    case 'build':
      return 'building preview…';
    default:
      return event.type;
  }
};

/** Minimal floating suggestion list for @mentions, with keyboard navigation. */
class MentionList {
  private props!: SuggestionProps<AssetDTO>;
  private element: HTMLDivElement | null = null;
  private selectedIndex = 0;

  setProps(props: SuggestionProps<AssetDTO>): void {
    this.props = props;
    this.selectedIndex = 0;
    this.render();
  }

  onKeyDown({ event }: SuggestionKeyDownProps): boolean {
    if (event.key === 'ArrowUp') {
      this.selectedIndex = Math.max(0, this.selectedIndex - 1);
      this.render();
      return true;
    }
    if (event.key === 'ArrowDown') {
      this.selectedIndex = Math.min(this.props.items.length - 1, this.selectedIndex + 1);
      this.render();
      return true;
    }
    if (event.key === 'Enter') {
      const selected = this.props.items[this.selectedIndex];
      if (selected) this.props.command({ id: selected.id, label: selected.name });
      this.destroy();
      return true;
    }
    return false;
  }

  private render(): void {
    const { items, command, clientRect } = this.props;
    this.destroy();
    if (clientRect == null || items.length === 0) return;
    const element = document.createElement('div');
    element.className =
      'fixed z-50 min-w-44 overflow-hidden rounded-md border border-border bg-popover p-1 text-sm shadow-xl';
    items.forEach((item, index) => {
      const button = document.createElement('button');
      button.className = `flex w-full items-center gap-2 rounded px-2 py-1.5 text-left ${
        index === this.selectedIndex ? 'bg-accent' : 'hover:bg-accent'
      }`;
      button.textContent = `${item.name} (${item.kind})`;
      button.onclick = () => command({ id: item.id, label: item.name });
      element.appendChild(button);
    });
    const rect = clientRect();
    if (rect) {
      element.style.left = `${rect.left}px`;
      element.style.top = `${rect.bottom + 4}px`;
    }
    document.body.appendChild(element);
    this.element = element;
  }

  destroy(): void {
    this.element?.remove();
    this.element = null;
  }
}

const component = new MentionList();

/**
 * Built-in Remotion effects selectable for one prompt item, grouped by
 * category. Audio tracks only offer the audio effects.
 */
function EffectsPicker({
  selected,
  audioTrack,
  disabled,
  onToggle,
}: {
  selected: string[];
  audioTrack: boolean;
  disabled: boolean;
  onToggle: (next: string[]) => void;
}) {
  const effects = audioTrack
    ? ITEM_EFFECTS.filter((effect) => effect.category === 'Audio')
    : ITEM_EFFECTS.filter((effect) => effect.category !== 'Audio');
  const categories = [...new Set(effects.map((effect) => effect.category))];
  const byCategory = (category: EffectSpec['category']) =>
    effects.filter((effect) => effect.category === category);
  const toggle = (id: string): void => {
    if (disabled) return;
    if (selected.includes(id)) {
      onToggle(selected.filter((effectId) => effectId !== id));
    } else if (selected.length < MAX_ITEM_EFFECTS) {
      onToggle([...selected, id]);
    } else {
      toast.error(`At most ${MAX_ITEM_EFFECTS} effects per item.`);
    }
  };

  return (
    <div className='mt-4'>
      <div className='mb-1.5 flex items-center gap-1.5'>
        <Wand2 className='h-3.5 w-3.5 text-muted-foreground' />
        <span className='text-xs font-medium text-muted-foreground'>
          Effects ({selected.length}/{MAX_ITEM_EFFECTS})
        </span>
      </div>
      {selected.length > 0 ? (
        <div className='mb-2 flex flex-wrap gap-1'>
          {selected.map((id) => {
            const effect = ITEM_EFFECTS.find((candidate) => candidate.id === id);
            return (
              <button
                key={id}
                type='button'
                onClick={() => toggle(id)}
                disabled={disabled}
                className='flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-[11px] text-primary-foreground'
                title={effect ? `${effect.description} — click to remove` : 'Remove'}
              >
                {effect?.name ?? id}
                <X className='h-3 w-3' />
              </button>
            );
          })}
        </div>
      ) : null}
      <div className='max-h-44 space-y-2.5 overflow-y-auto rounded-md border border-border p-2'>
        {categories.map((category) => (
          <div key={category}>
            <p className='mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground'>
              {category}
            </p>
            <div className='flex flex-wrap gap-1'>
              {byCategory(category).map((effect) => {
                const active = selected.includes(effect.id);
                return (
                  <button
                    key={effect.id}
                    type='button'
                    onClick={() => toggle(effect.id)}
                    disabled={disabled}
                    title={effect.description}
                    className={cn(
                      'rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                      active
                        ? 'border-primary/60 bg-primary/20 text-foreground'
                        : 'border-border text-muted-foreground hover:border-primary/40 hover:text-foreground',
                    )}
                  >
                    {effect.name}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <p className='mt-1 text-[11px] text-muted-foreground'>
        Selected effects are passed to the writing agent as implementation requirements.
      </p>
    </div>
  );
}
