import { NonRetryableJobError } from '@/server/jobs/non-retryable';

export interface PreflightItem {
  id: string;
  source: string;
  status: string;
  prompt: string | null;
  refSceneId: string | null;
}

export interface PreflightScene {
  id: string;
  title: string;
  fps: number;
  width: number;
  height: number;
  items: PreflightItem[];
}

/**
 * Lists everything that would make an export unfit to publish: generated
 * clips that are not `ready` would render as placeholders (or outdated code),
 * including clips inside nested scene references.
 */
export const findRenderBlockers = (
  rootSceneIds: string[],
  scenes: ReadonlyMap<string, PreflightScene>,
): string[] => {
  const blockers: string[] = [];
  const seen = new Set<string>();
  const visit = (sceneId: string): void => {
    if (seen.has(sceneId)) return;
    seen.add(sceneId);
    const scene = scenes.get(sceneId);
    if (!scene) {
      blockers.push(`A referenced scene (${sceneId}) no longer exists.`);
      return;
    }
    for (const item of scene.items) {
      if (item.source === 'prompt' && item.status !== 'ready') {
        const label = (item.prompt ?? item.id).split('\n')[0]!.slice(0, 60);
        blockers.push(`"${scene.title}": clip "${label}" is ${item.status}.`);
      }
      if (item.source === 'scene' && item.refSceneId) visit(item.refSceneId);
    }
  };
  rootSceneIds.forEach(visit);
  return blockers;
};

export const assertRenderable = (
  rootSceneIds: string[],
  scenes: ReadonlyMap<string, PreflightScene>,
  options: { allowDraft: boolean },
): string[] => {
  const roots = rootSceneIds.map((id) => scenes.get(id)).filter((s) => s !== undefined);
  // Mixed formats can never be exported correctly, draft or not.
  const formats = new Set(roots.map((s) => `${s.width}x${s.height}@${s.fps}`));
  if (formats.size > 1) {
    throw new NonRetryableJobError(
      `All exported scenes must share one size and fps (found: ${[...formats].join(', ')}).`,
    );
  }
  const blockers = findRenderBlockers(rootSceneIds, scenes);
  if (blockers.length > 0 && !options.allowDraft) {
    const shown = blockers.slice(0, 8).join(' ');
    const more = blockers.length > 8 ? ` …and ${blockers.length - 8} more.` : '';
    throw new NonRetryableJobError(
      `Not production ready — generate these clips first: ${shown}${more} (Set RENDER_ALLOW_DRAFT=true to export a draft anyway.)`,
    );
  }
  return blockers;
};
