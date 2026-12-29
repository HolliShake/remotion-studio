import { asc, eq, inArray } from 'drizzle-orm';
import { err, ok } from 'neverthrow';
import type { Db } from '@/server/db/db';
import {
  asset,
  project,
  scene,
  track,
  trackItem,
  type Asset,
  type Scene,
  type TrackItem,
} from '@/server/db/schema';
import { NotFoundError, type DomainError } from '@/shared/errors';
import type { Result } from 'neverthrow';
import type { FileWorkspace } from '@/modules/projects/application/ports';
import type { JobQueue } from '@/server/jobs/queue';
import type { TimelineService } from '../application/ports';
import { autoTrackTitle, effectiveTrackAudio } from '../domain/track';
import { TRANSITION_IMPORTS } from '@/modules/effects/domain/effects-catalog';

interface LoadedScene {
  scene: Scene;
  projectAbsPath: string;
  projectId: string;
}

const MAX_NESTING_DEPTH = 3;

/**
 * The app-owned audio helper of every scene. The compiler wraps prompt items
 * in its context; components that make sound read the effective volume with
 * useTrackVolume() so the mixer's fader, mute and solo actually silence them.
 */
const AUDIO_HELPER = `import { createContext, useContext } from 'react';

export interface TrackAudio {
  /** Mixer gain; 0 when the track is muted or soloed out. */
  volume: number;
  muted: boolean;
}

export const TrackAudioContext = createContext<TrackAudio>({ volume: 1, muted: false });

/**
 * The effective volume multiplier for a component that makes sound.
 * Pass your own level (0..1) to combine it with the track's mixer state.
 */
export const useTrackVolume = (level = 1): number => {
  const audio = useContext(TrackAudioContext);
  return audio.muted ? 0 : audio.volume * level;
};
`;

const PLACEHOLDER_LABEL: Record<TrackItem['status'], string> = {
  draft: 'Draft item',
  generating: 'Generating…',
  ready: 'Ready',
  stale: 'Stale — regenerate',
  failed: 'Generation failed',
};

/**
 * Each item becomes a `<Sequence from={startFrame} durationInFrames={n}>`.
 * Item components must read their length from `useVideoConfig()`, so a
 * resize rescales the animation. A nested scene imports that scene's
 * timeline inside a sequence.
 */
export const createTimelineService = (deps: {
  db: Db;
  workspace: FileWorkspace;
  queue: JobQueue;
}): TimelineService => {
  const { db, workspace, queue } = deps;

  const loadScene = async (sceneId: string): Promise<LoadedScene | undefined> => {
    const row = await db
      .select({ scene, projectAbsPath: project.projectAbsPath, projectId: project.id })
      .from(scene)
      .innerJoin(project, eq(scene.projectId, project.id))
      .where(eq(scene.id, sceneId))
      .get();
    return row
      ? { scene: row.scene, projectAbsPath: row.projectAbsPath, projectId: row.projectId }
      : undefined;
  };

  const loadAssets = async (assetIds: (string | null)[]): Promise<Map<string, Asset>> => {
    const unique = [...new Set(assetIds.filter((id): id is string => id != null))];
    if (unique.length === 0) return new Map();
    const rows = await db.select().from(asset).where(inArray(asset.id, unique));
    return new Map(rows.map((row) => [row.id, row]));
  };

  const compileScene = async (
    loaded: LoadedScene,
    depth: number,
    compiling: Set<string>,
  ): Promise<Result<void, DomainError>> => {
    const { scene: parentScene, projectAbsPath } = loaded;
    // Self-repair: a scene row without its folder on disk (deleted, partial
    // restore, crashed scaffold) is restored from git — or re-scaffolded —
    // before compiling, so the compiler never crashes on a missing src/.
    await workspace.ensureSceneSources(projectAbsPath, parentScene);
    const tracks = await db
      .select()
      .from(track)
      .where(eq(track.sceneId, parentScene.id))
      .orderBy(asc(track.position));
    const items = await db.select().from(trackItem).orderBy(asc(trackItem.startFrame));

    const sceneItems = items.filter((item) => tracks.some((t) => t.id === item.trackId));

    const assets = await loadAssets(sceneItems.map((item) => item.assetId));

    // Nested scenes are compiled first so their timeline import always exists.
    if (depth < MAX_NESTING_DEPTH) {
      const refIds = [
        ...new Set(
          sceneItems.filter((item) => item.refSceneId).map((item) => item.refSceneId as string),
        ),
      ];
      for (const refId of refIds) {
        if (refId === parentScene.id || compiling.has(refId)) continue;
        const refLoaded = await loadScene(refId);
        if (refLoaded) {
          compiling.add(parentScene.id);
          const result = await compileScene(refLoaded, depth + 1, compiling);
          compiling.delete(parentScene.id);
          if (result.isErr()) return result;
        }
      }
    }

    // item entry file existence
    const entryExists = new Map<string, boolean>();
    for (const item of sceneItems) {
      entryExists.set(
        item.id,
        await workspace.itemEntryFileExists(projectAbsPath, parentScene.slug, item.id),
      );
    }

    // A `ready` item whose component file is gone is an inconsistent state
    // (e.g. a workspace rollback raced an earlier generation). Never render
    // a misleading "Ready" placeholder: demote the item to `stale` so the
    // timeline says what is true and the UI asks for a regeneration.
    const missingEntryItems = sceneItems.filter(
      (item) =>
        item.source === 'prompt' && item.status === 'ready' && entryExists.get(item.id) === false,
    );
    for (const item of missingEntryItems) {
      entryExists.set(item.id, false);
      await db
        .update(trackItem)
        .set({ status: 'stale', updatedAt: new Date() })
        .where(eq(trackItem.id, item.id))
        .catch(() => undefined);
      // The in-memory row follows, so this compile's placeholder already
      // tells the truth ("Stale — regenerate") instead of "Ready".
      item.status = 'stale';
    }

    const identifier = (prefix: string, id: string) => `${prefix}_${id.replace(/-/g, '_')}`;

    const remotionImports = new Set<string>(['AbsoluteFill', 'Sequence']);
    if (sceneItems.some((i) => i.assetId && assets.get(i.assetId)?.kind === 'audio')) {
      remotionImports.add('Audio');
      remotionImports.add('staticFile');
    }
    if (sceneItems.some((i) => i.assetId && assets.get(i.assetId)?.kind === 'image')) {
      remotionImports.add('Img');
      remotionImports.add('staticFile');
    }
    if (sceneItems.some((i) => i.assetId && assets.get(i.assetId)?.kind === 'video')) {
      remotionImports.add('OffthreadVideo');
      remotionImports.add('staticFile');
    }

    const itemImports: string[] = [];
    const audioImports = new Set<string>();
    const sceneImports: string[] = [];
    const transitionImports = new Set<string>();
    const body: string[] = [];

    const renderAsset = (item: TrackItem, assetRow: Asset, gain: number): string => {
      // Mixer fader (track gain) multiplies the clip volume.
      const volume = ((item.volume / 100) * gain).toFixed(3);
      const src = `staticFile('${assetRow.relativePath}')`;
      if (assetRow.kind === 'audio') {
        return `<Audio src={${src}} volume={${volume}}${
          item.trimStartFrame > 0 ? ` startFrom={${item.trimStartFrame}}` : ''
        } />`;
      }
      if (assetRow.kind === 'image') {
        return `<Img src={${src}} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />`;
      }
      return `<OffthreadVideo src={${src}} volume={${volume}}${
        item.trimStartFrame > 0 ? ` startFrom={${item.trimStartFrame}}` : ''
      } style={{ width: '100%', height: '100%' }} />`;
    };

    const placeholder = (item: TrackItem): string => {
      const label = PLACEHOLDER_LABEL[item.status] ?? 'Draft item';
      return [
        "<AbsoluteFill style={{ backgroundColor: '#14141d', color: '#6b7280',",
        "  justifyContent: 'center', alignItems: 'center', fontFamily: 'sans-serif', fontSize: 36 }}>",
        `  <span>${escapeJsx(label)}</span>`,
        '</AbsoluteFill>',
      ].join('\n      ');
    };

    /** The item content (nested scene, asset or prompt component), shared by
     *  plain Sequences and TransitionSeries. */
    const renderItemContent = async (
      item: TrackItem,
      audio: { gain: number; muted: boolean },
      indent: string,
    ): Promise<string> => {
      if (item.source === 'scene' && item.refSceneId) {
        const refScene = await db.select().from(scene).where(eq(scene.id, item.refSceneId)).get();
        if (refScene) {
          const importName = identifier('SceneTimeline', refScene.id);
          sceneImports.push(
            `import { Timeline as ${importName} } from '../../${refScene.slug}/src/timeline.generated';`,
          );
          return `${indent}<${importName} />`;
        }
        return `${indent}${placeholder(item)}`;
      }
      if (item.source === 'asset' && item.assetId) {
        const assetRow = assets.get(item.assetId);
        return `${indent}${assetRow ? renderAsset(item, assetRow, audio.gain) : placeholder(item)}`;
      }
      // prompt item: agent-owned component in src/items/<itemId>/, wrapped in
      // the shared audio context so useTrackVolume() sees the mixer state.
      if (entryExists.get(item.id)) {
        const importName = identifier('Item', item.id);
        itemImports.push(`import ${importName} from './items/${item.id}';`);
        return [
          `${indent}<TrackAudioContext.Provider value={{ volume: ${audio.gain.toFixed(3)}, muted: ${audio.muted} }}>`,
          `${indent}  <${importName} />`,
          `${indent}</TrackAudioContext.Provider>`,
        ].join('\n');
      }
      return `${indent}${placeholder(item)}`;
    };

    /** A track uses TransitionSeries only when a transition is set and every
     *  item directly follows the previous one (no gaps). */
    const isConsecutive = (items: TrackItem[]): boolean =>
      items.every(
        (item, index) =>
          index === 0 ||
          items[index - 1]!.startFrame + items[index - 1]!.durationInFrames === item.startFrame,
      );

    const audioByTrack = effectiveTrackAudio(tracks);

    for (const trackRow of tracks) {
      const trackItems = sceneItems
        .filter((item) => item.trackId === trackRow.id)
        .sort((a, b) => a.startFrame - b.startFrame);
      const audio = audioByTrack.get(trackRow.id) ?? { gain: 1, muted: false };

      // Kdenlive semantics: mute + solo resolve to one effective mute, and
      // the fader gain scales every clip's volume on the track.
      if (trackRow.type === 'audio') {
        if (audio.muted) continue; // audio tracks carry sound only
        for (const item of trackItems) {
          const assetRow = item.assetId ? assets.get(item.assetId) : undefined;
          if (!assetRow) continue;
          body.push(
            `      <Sequence from={${item.startFrame}} durationInFrames={${item.durationInFrames}} name="audio-${item.id.slice(0, 8)}">`,
            `        ${renderAsset(item, assetRow, audio.gain)}`,
            '      </Sequence>',
          );
        }
        continue;
      }

      const transitionSpec = trackRow.transition
        ? TRANSITION_IMPORTS[trackRow.transition]
        : undefined;
      if (transitionSpec && trackItems.length > 1 && isConsecutive(trackItems)) {
        // Back-to-back items with a built-in transition between each pair.
        transitionImports.add(
          `import { ${transitionSpec.name} as ${identifier('Presentation', trackRow.id)} } from '${transitionSpec.module}';`,
        );
        transitionImports.add(
          "import { TransitionSeries, linearTiming } from '@remotion/transitions';",
        );
        const presentation = identifier('Presentation', trackRow.id);
        body.push(
          `      <Sequence from={${trackItems[0]!.startFrame}} name="track-${trackRow.id.slice(0, 8)}">`,
          '        <TransitionSeries>',
        );
        for (const [index, item] of trackItems.entries()) {
          body.push(
            `          <TransitionSeries.Sequence durationInFrames={${item.durationInFrames}} name="item-${item.id.slice(0, 8)}">`,
          );
          body.push(await renderItemContent(item, audio, '            '));
          body.push('          </TransitionSeries.Sequence>');
          const next = trackItems[index + 1];
          if (next) {
            // Keep the overlap well inside both neighbors.
            const overlap = Math.max(
              3,
              Math.min(15, Math.floor(Math.min(item.durationInFrames, next.durationInFrames) / 3)),
            );
            body.push(
              `          <TransitionSeries.Transition presentation={${presentation}()} timing={linearTiming({ durationInFrames: ${overlap} })} />`,
            );
          }
        }
        body.push('        </TransitionSeries>', '      </Sequence>');
        continue;
      }

      for (const item of trackItems) {
        body.push(
          `      <Sequence from={${item.startFrame}} durationInFrames={${item.durationInFrames}} name="item-${item.id.slice(0, 8)}">`,
        );
        body.push(await renderItemContent(item, audio, '        '));
        body.push('      </Sequence>');
      }
    }

    // Prompt items read the mixer through this shared, app-owned helper.
    audioImports.add("import { TrackAudioContext } from './audio';");
    await workspace.writeGeneratedSceneFile(
      projectAbsPath,
      parentScene.slug,
      'audio.ts',
      AUDIO_HELPER,
    );

    const timeline = [
      '// AUTO-GENERATED by the studio from the database. Do not edit.',
      `// scene: ${parentScene.title} (${parentScene.width}x${parentScene.height} @ ${parentScene.fps}fps)`,
      "import React from 'react';",
      `import { ${[...remotionImports].sort().join(', ')} } from 'remotion';`,
      ...transitionImports,
      ...sceneImports,
      ...itemImports,
      ...audioImports,
      '',
      'export const Timeline: React.FC = () => (',
      "  <AbsoluteFill style={{ backgroundColor: '#0b0b12' }}>",
      ...(body.length > 0 ? body : ['      {/* empty scene */}']),
      '  </AbsoluteFill>',
      ');',
      '',
    ].join('\n');

    const root = [
      '// AUTO-GENERATED by the studio. The composition metadata follows the database.',
      "import { Composition } from 'remotion';",
      "import { Timeline } from './timeline.generated';",
      '',
      `export const SCENE_ID = '${parentScene.id}';`,
      '',
      'export const RemotionRoot: React.FC = () => (',
      '  <Composition',
      '    id={SCENE_ID}',
      '    component={Timeline}',
      `    durationInFrames={${parentScene.durationInFrames}}`,
      `    fps={${parentScene.fps}}`,
      `    width={${parentScene.width}}`,
      `    height={${parentScene.height}}`,
      '  />',
      ');',
      '',
    ].join('\n');

    await workspace.writeGeneratedSceneFile(
      projectAbsPath,
      parentScene.slug,
      'timeline.generated.tsx',
      timeline,
    );
    await workspace.writeGeneratedSceneFile(projectAbsPath, parentScene.slug, 'Root.tsx', root);

    // The project Root is one Remotion entry that holds every scene as a
    // composition view; re-register all of the project's scenes now that
    // this scene's timeline is on disk.
    const projectScenes = await db
      .select({
        id: scene.id,
        slug: scene.slug,
        durationInFrames: scene.durationInFrames,
        fps: scene.fps,
        width: scene.width,
        height: scene.height,
      })
      .from(scene)
      .where(eq(scene.projectId, loaded.projectId))
      .orderBy(asc(scene.position));
    await workspace.writeProjectRoot(projectAbsPath, projectScenes);
    return ok();
  };

  return {
    async ensureDefaultTracks(sceneId) {
      const existing = await db.select().from(track).where(eq(track.sceneId, sceneId));
      if (existing.length > 0) return;
      await db.insert(track).values([
        {
          id: crypto.randomUUID(),
          sceneId,
          type: 'video',
          title: autoTrackTitle('video', 0),
          position: 0,
        },
        {
          id: crypto.randomUUID(),
          sceneId,
          type: 'audio',
          title: autoTrackTitle('audio', 0),
          position: 1,
        },
      ]);
    },

    async compile(sceneId, options): Promise<Result<void, DomainError>> {
      try {
        const loaded = await loadScene(sceneId);
        if (!loaded) return err(new NotFoundError('scene'));
        const result = await compileScene(loaded, 0, new Set());
        if (result.isErr()) return result;
        // The preview iframe is rebuilt by the worker for every change —
        // unless the caller is the preview job itself (self-repair).
        if (options?.enqueuePreview !== false) {
          await queue.enqueue({
            projectId: loaded.projectId,
            kind: 'preview',
            payload: { sceneId },
          });
        }
        return ok();
      } catch (error) {
        return err(error as DomainError);
      }
    },
  };
};

const escapeJsx = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&#39;');
