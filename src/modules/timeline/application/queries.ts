import { NotFoundError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import type { TrackItemState, ItemStatus, ItemSource } from '../domain/track-item';
import type { TrackState } from '../domain/track';
import type { TrackItemRepository, TrackRepository, TrackItemWithContext } from './ports';
import type { SceneRepository } from '@/modules/scenes/application/ports';
import type { AssetEntity } from '@/modules/assets/domain/asset';

export type TrackItemDTO = {
  id: string;
  trackId: string;
  source: ItemSource;
  prompt: string | null;
  assetId: string | null;
  refSceneId: string | null;
  /** Title of the referenced scene, for scene-remix clips. */
  refSceneTitle: string | null;
  startFrame: number;
  durationInFrames: number;
  trimStartFrame: number;
  volume: number;
  effects: string[];
  status: ItemStatus;
  mentionedAssets: { id: string; name: string; kind: AssetEntity['kind'] }[];
  /** Audio peaks (0..1, ~25/s) when the attached asset is decoded audio. */
  waveform: number[] | null;
  /** Duration of the attached asset in ms, for waveform alignment. */
  assetDurationMs: number | null;
  /** Kind of the attached asset (thumbnail filmstrip decision). */
  assetKind: AssetEntity['kind'] | null;
  /** Workspace path of the attached asset, for thumbnail URLs. */
  assetPath: string | null;
};

export type TrackDTO = {
  id: string;
  sceneId: string;
  type: TrackState['type'];
  title: string;
  position: number;
  muted: boolean;
  /** Mixer fader gain in percent. */
  volume: number;
  /** Solo flag for the audio mixer. */
  solo: boolean;
  /** Lock: blocks every edit to the track's clips. */
  locked: boolean;
  /** Built-in transition id between consecutive items, or null. */
  transition: string | null;
  items: TrackItemDTO[];
};

export type SceneTimelineDTO = {
  sceneId: string;
  tracks: TrackDTO[];
};

export interface TimelineQueriesDeps {
  tracks: TrackRepository;
  items: TrackItemRepository & {
    assetsForItems(actor: Actor, itemIds: string[]): Promise<Map<string, AssetEntity[]>>;
  };
  scenes: SceneRepository;
}

export const getSceneTimeline =
  (deps: TimelineQueriesDeps) =>
  async (actor: Actor, sceneId: string): Promise<SceneTimelineDTO> => {
    const tracks = await deps.tracks.listBySceneForUser(actor, sceneId);
    if (tracks.length === 0) throw new NotFoundError('scene');
    const items = await deps.items.listBySceneForUser(actor, sceneId);
    const assetMap = await deps.items.assetsForItems(
      actor,
      items.map((i) => i.id),
    );
    const attachedAssets = await deps.items.attachedAssets(
      actor,
      items.map((i) => i.assetId),
    );
    const byTrack = new Map<string, TrackItemState[]>();
    for (const item of items) {
      const bucket = byTrack.get(item.trackId) ?? [];
      bucket.push(item);
      byTrack.set(item.trackId, bucket);
    }
    // Referenced scenes are resolved once for the whole timeline (remix clips).
    const refSceneTitles = new Map<string, string>();
    for (const item of items) {
      if (item.refSceneId && !refSceneTitles.has(item.refSceneId)) {
        const refScene = await deps.scenes.findByIdForUser(actor, item.refSceneId);
        refSceneTitles.set(item.refSceneId, refScene?.title ?? '(deleted scene)');
      }
    }
    const trackDTOs: TrackDTO[] = tracks
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((track) => ({
        id: track.id,
        sceneId: track.sceneId,
        type: track.type,
        title: track.title,
        position: track.position,
        muted: track.muted,
        volume: track.volume,
        solo: track.solo,
        locked: track.locked,
        transition: track.transition,
        items: (byTrack.get(track.id) ?? [])
          .slice()
          .sort((a, b) => a.startFrame - b.startFrame)
          .map((item) =>
            toTrackItemDTO(
              item,
              assetMap.get(item.id) ?? [],
              attachedAssets,
              refSceneTitles.get(item.refSceneId ?? '') ?? null,
            ),
          ),
      }));
    return {
      sceneId,
      tracks: trackDTOs,
    } satisfies SceneTimelineDTO;
  };

export const getTrackItem =
  (deps: TimelineQueriesDeps) =>
  async (actor: Actor, itemId: string): Promise<TrackItemDTO> => {
    const loaded = await deps.items.findByIdForUser(actor, itemId);
    if (!loaded) throw new NotFoundError('track item');
    const assetMap = await deps.items.assetsForItems(actor, [itemId]);
    const attached = await deps.items.attachedAssets(actor, [loaded.item.assetId]);
    let refSceneTitle: string | null = null;
    if (loaded.item.refSceneId) {
      const refScene = await deps.scenes.findByIdForUser(actor, loaded.item.refSceneId);
      refSceneTitle = refScene?.title ?? '(deleted scene)';
    }
    return toTrackItemDTO(loaded.item, assetMap.get(itemId) ?? [], attached, refSceneTitle);
  };

const toTrackItemDTO = (
  item: TrackItemState,
  assets: AssetEntity[],
  assetMap?: Map<string, AssetEntity>,
  refSceneTitle?: string | null,
): TrackItemDTO => {
  const attached = item.assetId ? assetMap?.get(item.assetId) : undefined;
  return {
    id: item.id,
    trackId: item.trackId,
    source: item.source,
    prompt: item.prompt,
    assetId: item.assetId,
    refSceneId: item.refSceneId,
    refSceneTitle: refSceneTitle ?? null,
    startFrame: item.startFrame,
    durationInFrames: item.durationInFrames,
    trimStartFrame: item.trimStartFrame,
    volume: item.volume,
    effects: item.effects,
    status: item.status,
    mentionedAssets: assets.map((a) => ({ id: a.id, name: fileNameOf(a), kind: a.kind })),
    waveform: attached?.waveform ?? null,
    assetDurationMs: attached?.durationMs ?? null,
    assetKind: attached?.kind ?? null,
    assetPath: attached?.relativePath ?? null,
  };
};

const fileNameOf = (asset: AssetEntity): string =>
  asset.relativePath.split('/').pop() ?? asset.relativePath;

/**
 * The item with the workspace coordinates code authors need (scene slug,
 * project folder, track type) — ownership-scoped like every other query.
 */
export const getItemContext =
  (deps: Pick<TimelineQueriesDeps, 'items'>) =>
  async (actor: Actor, itemId: string): Promise<TrackItemWithContext> => {
    const loaded = await deps.items.findByIdForUser(actor, itemId);
    if (!loaded) throw new NotFoundError('track item');
    return loaded;
  };
