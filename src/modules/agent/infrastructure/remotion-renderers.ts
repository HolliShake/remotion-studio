import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { StillRenderer } from '../application/ports';
import type { VideoRenderer } from '@/modules/render/application/ports';
import { logger } from '@/server/logger';
import { env } from '@/env';
import { parseFile } from 'music-metadata';
import type { RenderMediaOptions } from '@remotion/renderer';

/** One render at a time: renders are heavy. */
let renderChain: Promise<unknown> = Promise.resolve();
const queueRender = <T>(task: () => Promise<T>): Promise<T> => {
  const next = renderChain.then(task, task);
  renderChain = next.catch(() => undefined);
  return next;
};

const browser = () => ({ browserExecutable: env.REMOTION_BROWSER_EXECUTABLE ?? null });

/** Delivery settings accepted by web players and social platforms. */
export const productionEncoding = () =>
  ({
    codec: 'h264',
    crf: env.RENDER_CRF,
    pixelFormat: 'yuv420p',
    imageFormat: 'jpeg',
    jpegQuality: 95,
    colorSpace: 'bt709',
    audioCodec: 'aac',
    audioBitrate: '320k',
    enforceAudioTrack: true,
    concurrency: env.RENDER_CONCURRENCY ?? null,
  }) as const;

/** A truncated or empty file must never be reported as a finished export. */
export const verifyVideo = async (file: string, expectedSeconds: number): Promise<void> => {
  const { size } = await fs.stat(file);
  const { format } = await parseFile(file, { duration: true });
  const actual = format.duration ?? 0;
  if (size === 0 || Math.abs(actual - expectedSeconds) > 0.5) {
    throw new Error(
      `The rendered video is incomplete (${actual.toFixed(2)}s, expected ${expectedSeconds.toFixed(2)}s).`,
    );
  }
};

/** Renders to a hidden partial file, verifies it, then publishes atomically. */
const renderVerified = async (
  options: Omit<RenderMediaOptions, 'codec' | 'outputLocation'>,
  output: string,
  signal: AbortSignal | undefined,
): Promise<void> => {
  signal?.throwIfAborted();
  const { renderMedia, makeCancelSignal } = await import('@remotion/renderer');
  const { cancelSignal, cancel } = makeCancelSignal();
  signal?.addEventListener('abort', cancel, { once: true });
  const partial = path.join(path.dirname(output), `.partial-${path.basename(output)}`);
  try {
    await renderMedia({
      ...options,
      ...productionEncoding(),
      ...browser(),
      cancelSignal,
      outputLocation: partial,
    });
    const { durationInFrames, fps } = options.composition;
    await verifyVideo(partial, durationInFrames / fps);
    await fs.rename(partial, output);
  } finally {
    signal?.removeEventListener('abort', cancel);
    await fs.rm(partial, { force: true });
  }
};

const sceneEntry = (projectAbsPath: string, sceneSlug: string): string =>
  path.join(projectAbsPath, 'scenes', sceneSlug, 'src', 'index.ts');

/** Hash source files so edits to generated item components invalidate the bundle. */
const sceneSourceFingerprint = async (srcDir: string): Promise<string> => {
  const files: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    // A scene whose folder is missing on disk has nothing to hash — the
    // empty fingerprint lets the caller fail with a proper "entry point
    // missing" error (and the preview/render self-repair re-scaffold it)
    // instead of a raw ENOENT.
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const absPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(absPath);
      } else if (/\.(?:ts|tsx|js|jsx|css|json|svg)$/.test(entry.name)) {
        files.push(absPath);
      }
    }
  };

  // Every scene: nested scene references import sibling sources.
  const scenesDir = path.resolve(srcDir, '..', '..');
  const siblings = await fs.readdir(scenesDir).catch(() => []);
  for (const sibling of siblings) await walk(path.join(scenesDir, sibling, 'src'));
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    hash.update(path.relative(srcDir, file));
    hash.update(await fs.readFile(file));
  }
  return hash.digest('hex');
};

/** bundle() results cached per scene source version. */
const bundleCache = new Map<string, { fingerprint: string; serveUrl: string }>();

const clearProjectWebpackCaches = async (
  projectAbsPath: string,
  clearCache: (root: string, environment: 'production') => Promise<void>,
): Promise<void> => {
  const scenesDir = path.join(projectAbsPath, 'scenes');
  // The whole scenes/ folder may be missing (fresh or wiped workspace).
  const entries = await fs.readdir(scenesDir, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        try {
          await clearCache(path.join(scenesDir, entry.name), 'production');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }),
  );
};

const bundleScene = async (projectAbsPath: string, sceneSlug: string): Promise<string> => {
  const entry = sceneEntry(projectAbsPath, sceneSlug);
  const fingerprint = await sceneSourceFingerprint(path.dirname(entry));
  const cacheKey = `${projectAbsPath}:${sceneSlug}`;
  if (process.platform === 'win32') bundleCache.delete(cacheKey);
  const cached = bundleCache.get(cacheKey);
  if (cached && cached.fingerprint === fingerprint) return cached.serveUrl;

  const { bundle, BundlerInternals } = await import('@remotion/bundler');
  await clearProjectWebpackCaches(projectAbsPath, BundlerInternals.clearCache);
  const serveUrl = await bundle({
    entryPoint: entry,
    // Link instead of copying the project (renders, stills, assets) each time;
    // newly added assets are then visible to a cached bundle too.
    symlinkPublicDir: process.platform !== 'win32',
    onProgress: () => undefined,
    // publicDir = the project root, so staticFile('assets/…') resolves.
    publicDir: projectAbsPath,
    enableCaching: false,
    webpackOverride: (config) => config,
  });
  bundleCache.set(cacheKey, { fingerprint, serveUrl });
  return serveUrl;
};

export const createStillRenderer = (): StillRenderer => ({
  async renderStill({ projectAbsPath, sceneSlug, sceneId, frame }) {
    return queueRender(async () => {
      const serveUrl = await bundleScene(projectAbsPath, sceneSlug);
      const { selectComposition, renderStill } = await import('@remotion/renderer');
      const composition = await selectComposition({
        serveUrl,
        id: sceneId,
        inputProps: {},
        ...browser(),
      });
      const outDir = path.join(projectAbsPath, '.stills');
      await fs.mkdir(outDir, { recursive: true });
      const output = path.join(outDir, `${sceneId}-f${frame}-${Date.now()}.png`);
      await renderStill({
        composition,
        serveUrl,
        output,
        frame: Math.min(frame, Math.max(0, composition.durationInFrames - 1)),
        inputProps: {},
        ...browser(),
      });
      logger.debug({ output }, 'still rendered');
      return output;
    });
  },
});

export const createVideoRenderer = (): VideoRenderer => ({
  async renderScene({ projectAbsPath, scene, onProgress, signal }) {
    return queueRender(async () => {
      const serveUrl = await bundleScene(projectAbsPath, scene.slug);
      const { selectComposition } = await import('@remotion/renderer');
      const composition = await selectComposition({
        serveUrl,
        id: scene.sceneId,
        inputProps: {},
        ...browser(),
      });
      const rendersDir = path.join(projectAbsPath, 'renders');
      await fs.mkdir(rendersDir, { recursive: true });
      const output = path.join(rendersDir, `${scene.slug}-${Date.now()}.mp4`);
      await renderVerified(
        {
          composition,
          serveUrl,
          inputProps: {},
          onProgress: ({ progress }) => onProgress(progress),
        },
        output,
        signal,
      );
      return output;
    });
  },

  async renderProject({ projectAbsPath, scenes, onProgress, signal }) {
    return queueRender(async () => {
      if (scenes.length === 0) throw new Error('The project has no scenes to export.');
      const fpsSet = new Set(scenes.map((scene) => scene.fps));
      if (fpsSet.size > 1) {
        throw new Error(
          `All scenes must share the same fps to export the project (found: ${[...fpsSet].join(', ')}).`,
        );
      }

      // Cumulative start frames: the export plays the scenes in `position` order.
      let offset = 0;
      const withStart = scenes.map((scene) => {
        const startFrame = offset;
        offset += scene.durationInFrames;
        return { scene, startFrame };
      });

      // A generated composition that plays every scene timeline in order.
      const srcDir = path.join(projectAbsPath, '.export', 'src');
      await fs.mkdir(srcDir, { recursive: true });
      const imports = withStart
        .map(
          ({ scene }, index) =>
            `import { Timeline as Scene${index} } from '../../scenes/${scene.slug}/src/timeline.generated';`,
        )
        .join('\n');
      const sequences = withStart
        .map(
          ({ scene, startFrame }, index) =>
            `      <Sequence from={${startFrame}} durationInFrames={${scene.durationInFrames}}>\n        <Scene${index} />\n      </Sequence>`,
        )
        .join('\n');
      const totalDuration = offset;
      const first = withStart[0]!.scene;
      await fs.writeFile(
        path.join(srcDir, 'index.tsx'),
        [
          '// AUTO-GENERATED project export composition.',
          "import React from 'react';",
          "import { AbsoluteFill, Composition, registerRoot, Sequence } from 'remotion';",
          imports,
          '',
          'const ExportTimeline: React.FC = () => (',
          "  <AbsoluteFill style={{ backgroundColor: '#0b0b12' }}>",
          sequences,
          '  </AbsoluteFill>',
          ');',
          '',
          'const RemotionRoot: React.FC = () => (',
          `  <Composition id="project-export" component={ExportTimeline} durationInFrames={${totalDuration}} fps={${first.fps}} width={${first.width}} height={${first.height}} />`,
          ');',
          'registerRoot(RemotionRoot);',
          '',
        ].join('\n'),
      );

      const [{ bundle }, renderer] = await Promise.all([
        import('@remotion/bundler'),
        import('@remotion/renderer'),
      ]);
      const serveUrl = await bundle({
        entryPoint: path.join(srcDir, 'index.tsx'),
        onProgress: () => undefined,
        publicDir: projectAbsPath,
        symlinkPublicDir: process.platform !== 'win32',
        webpackOverride: (config) => config,
      });
      const composition = await renderer.selectComposition({
        serveUrl,
        id: 'project-export',
        inputProps: {},
        ...browser(),
      });
      const rendersDir = path.join(projectAbsPath, 'renders');
      await fs.mkdir(rendersDir, { recursive: true });
      const output = path.join(rendersDir, `export-${Date.now()}.mp4`);
      await renderVerified(
        {
          composition,
          serveUrl,
          inputProps: {},
          onProgress: ({ progress }) => onProgress(progress),
        },
        output,
        signal,
      );
      return output;
    });
  },
});
