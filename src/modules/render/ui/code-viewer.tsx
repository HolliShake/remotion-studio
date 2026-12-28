'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { Tree } from 'react-arborist';
import { FileCode2, FileJson } from 'lucide-react';
import { api } from '@/shared/api-client';
import { Button } from '@/shared/ui/button';
import { cn } from '@/shared/utils';
import { useTimelineStore } from '@/modules/timeline/ui/timeline-store';

/** Monaco in read-only mode, loaded client-side only. */
const MonacoEditor = dynamic(() => import('@monaco-editor/react').then((m) => m.default), {
  ssr: false,
  loading: () => (
    <div className='flex h-full items-center justify-center text-sm text-muted-foreground'>
      Loading editor…
    </div>
  ),
});

export function CodeViewer({ sceneId }: { sceneId: string }) {
  const selectedItemId = useTimelineStore((s) => s.selectedItemId);

  const { data } = useQuery({
    queryKey: ['scene-files', sceneId],
    queryFn: () => api.get<{ files: string[] }>(`/api/scenes/${sceneId}/files`),
  });

  // Selecting a track item opens its index.tsx: derived during render, with a
  // manual override when the user picks another file in the tree.
  const [fileOverride, setFileOverride] = useState<string | null>(null);
  const selectedFile =
    fileOverride ?? (selectedItemId ? `items/${selectedItemId}/index.tsx` : null);
  const setSelectedFile = (file: string): void => {
    setFileOverride(file);
  };

  // The open file reloads when a generation job or timeline edit changes it.
  const { data: content } = useQuery({
    queryKey: ['scene-file', sceneId, selectedFile],
    enabled: selectedFile !== null,
    queryFn: () =>
      api.get<
        | { status: 'available'; content: string }
        | { status: 'draft' | 'generating' | 'ready' | 'stale' | 'failed'; content: null }
      >(`/api/scenes/${sceneId}/files/content?path=${encodeURIComponent(selectedFile ?? '')}`),
    refetchInterval: 4000,
  });

  const files = data?.files ?? [];

  return (
    <div className='flex h-full min-h-0'>
      <div className='w-56 shrink-0 overflow-y-auto border-r border-border p-2'>
        <Tree
          data={filesToTree(files)}
          onSelect={(nodes) => {
            const node = nodes[0];
            if (node?.isLeaf && typeof node.id === 'string') setSelectedFile(node.id);
          }}
          openByDefault={false}
          height={600}
          indent={14}
          rowHeight={26}
        >
          {(nodeProps) => {
            const { node, style } = nodeProps;
            return (
              <div
                style={{ ...style, alignItems: 'center', display: 'flex', gap: 6 }}
                className={cn(
                  'cursor-pointer rounded px-1 text-[13px]',
                  selectedFile === node.id ? 'bg-primary/15 text-foreground' : 'hover:bg-accent/60',
                )}
                onClick={() => {
                  if (node.isLeaf && typeof node.id === 'string') {
                    setSelectedFile(node.id);
                  } else {
                    node.toggle();
                  }
                }}
              >
                {node.isLeaf ? (
                  node.id.endsWith('.json') ? (
                    <FileJson className='h-3.5 w-3.5 text-amber-400/80' />
                  ) : (
                    <FileCode2 className='h-3.5 w-3.5 text-sky-400/80' />
                  )
                ) : (
                  <span className='inline-block h-3.5 w-3.5 text-center text-[10px] text-muted-foreground'>
                    ▸
                  </span>
                )}
                <span className='truncate'>
                  {node.isLeaf ? fileName(node.id as string) : node.id}
                </span>
              </div>
            );
          }}
        </Tree>
      </div>
      <div className='relative min-w-0 flex-1'>
        {selectedFile ? (
          <>
            <MonacoEditor
              language={selectedFile.endsWith('.json') ? 'json' : 'typescript'}
              theme='vs-dark'
              value={content?.content ?? ''}
              options={{
                readOnly: true,
                minimap: { enabled: false },
                fontSize: 13,
                automaticLayout: true,
                scrollBeyondLastLine: false,
              }}
            />
            {content && content.status !== 'available' ? (
              <div className='absolute inset-0 flex items-center justify-center bg-background/80 px-6 text-center text-sm text-muted-foreground'>
                {itemFileStatusMessage(content.status)}
              </div>
            ) : null}
          </>
        ) : (
          <div className='flex h-full items-center justify-center text-sm text-muted-foreground'>
            Select a file to inspect the generated TypeScript.
          </div>
        )}
        {selectedFile ? (
          <Button
            variant='outline'
            size='sm'
            className='absolute right-3 top-3'
            disabled={!content?.content}
            onClick={() => {
              void navigator.clipboard.writeText(content?.content ?? '');
            }}
          >
            Copy
          </Button>
        ) : null}
      </div>
    </div>
  );
}

const fileName = (path: string): string => path.split('/').pop() ?? path;

const itemFileStatusMessage = (status: 'draft' | 'generating' | 'ready' | 'stale' | 'failed') => {
  switch (status) {
    case 'draft':
      return 'This item has not been generated yet.';
    case 'generating':
      return 'Generating item code…';
    case 'failed':
      return 'Generation failed; no item code is available.';
    case 'stale':
      return 'The item code is not available.';
    case 'ready':
      return 'The item is ready, but its source file is unavailable.';
  }
};

/** react-arborist data: folders as branches, files as leaves. */
type TreeNode = { id: string; name: string; children?: TreeNode[] };

const filesToTree = (files: string[]): TreeNode[] => {
  const root: TreeNode = { id: '', name: '', children: [] };
  for (const file of [...files].sort()) {
    const segments = file.split('/');
    let current = root;
    segments.forEach((segment, index) => {
      const isLeaf = index === segments.length - 1;
      const id = segments.slice(0, index + 1).join('/');
      let next = current.children?.find((child) => child.name === segment);
      if (!next) {
        next = isLeaf ? { id, name: segment } : { id, name: segment, children: [] };
        current.children?.push(next);
      }
      current = next;
    });
  }
  return root.children ?? [];
};
