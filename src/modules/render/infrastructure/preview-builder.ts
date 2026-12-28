import fs from 'node:fs/promises';
import path from 'node:path';
import { build, type Plugin } from 'esbuild';
import type { PreviewBuilder } from '../application/ports';

const ALLOWED_PACKAGES = ['remotion', 'react', 'react-dom', 'three', '@react-three/fiber'];

/**
 * Rejects imports outside the allowed package list — but only for imports
 * made from the scene's own files. Inside node_modules, allowed packages
 * legitimately resolve their own dependencies (e.g. react-dom → scheduler).
 */
const createImportGuard = (projectRoot: string): Plugin => ({
  name: 'studio-import-guard',
  setup(build) {
    build.onResolve({ filter: /.*/ }, (args) => {
      if (args.kind === 'entry-point') return null;
      const spec = args.path;
      if (spec.startsWith('.') || spec.startsWith('/')) return null;
      const importer = args.importer ?? '';
      if (!importer.startsWith(projectRoot)) return null; // package-internal import
      const base = spec.startsWith('@')
        ? spec.split('/').slice(0, 2).join('/')
        : spec.split('/')[0]!;
      if (ALLOWED_PACKAGES.includes(base) || spec.startsWith('@remotion/')) return null;
      return {
        errors: [
          {
            text: `Import "${spec}" is not allowed in preview bundles. Only remotion, @remotion/*, react, three, @react-three/fiber and relative files can be imported.`,
          },
        ],
      };
    });
  },
});

const INDEX_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>html,body{margin:0;padding:0;background:#000;height:100%;overflow:hidden}#root{height:100vh}</style>
</head>
<body>
<div id="root"></div>
<script src="./bundle.js"></script>
</body>
</html>
`;

/**
 * Builds each scene with esbuild into a bundle that mounts
 * `@remotion/player`, written to `<project>/.preview/<sceneId>/`.
 */
export const createPreviewBuilder = (): PreviewBuilder => ({
  async build(input, onProgress) {
    const projectRoot = input.projectAbsPath;
    const outDir = path.join(projectRoot, '.preview', input.sceneId);
    await onProgress?.('Preparing preview entry point.');
    await fs.mkdir(outDir, { recursive: true });

    const mountRuntime = path.join(__dirname, 'preview-runtime', 'mount.tsx');
    const timelineEntry = path.join(
      projectRoot,
      'scenes',
      input.slug,
      'src',
      'timeline.generated.tsx',
    );

    const entry = [
      `import { mountPreview } from ${JSON.stringify(mountRuntime)};`,
      `import { Timeline } from ${JSON.stringify(timelineEntry)};`,
      'mountPreview(Timeline, __SCENE__);',
      '',
    ].join('\n');
    const entryPath = path.join(outDir, 'entry.tsx');
    await fs.writeFile(entryPath, entry, 'utf8');

    let loadedModules = 0;
    let lastProgressAt = 0;
    const progressPlugin: Plugin = {
      name: 'studio-preview-progress',
      setup(build) {
        build.onLoad({ filter: /.*/ }, async (args) => {
          loadedModules += 1;
          const now = Date.now();
          if (onProgress && (loadedModules === 1 || now - lastProgressAt >= 750)) {
            lastProgressAt = now;
            const modulePath = path.relative(projectRoot, args.path) || path.basename(args.path);
            await onProgress(`Bundling module ${loadedModules}: ${modulePath}`);
          }
          return null;
        });
      },
    };

    await onProgress?.('Bundling scene and dependencies.');
    await build({
      entryPoints: [entryPath],
      bundle: true,
      format: 'iife',
      outfile: path.join(outDir, 'bundle.js'),
      jsx: 'automatic',
      platform: 'browser',
      target: 'es2020',
      define: {
        __SCENE__: JSON.stringify({
          sceneId: input.sceneId,
          projectId: input.projectId,
          fps: input.fps,
          width: input.width,
          height: input.height,
          durationInFrames: input.durationInFrames,
        }),
        'process.env.NODE_ENV': '"production"',
      },
      plugins: [createImportGuard(path.resolve(projectRoot)), progressPlugin],
      logLevel: 'silent',
    });

    await onProgress?.('Writing preview player files.');
    await fs.writeFile(path.join(outDir, 'index.html'), INDEX_HTML, 'utf8');
    // The entry is only needed for the build.
    await fs.rm(entryPath, { force: true });
  },
});
