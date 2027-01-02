#!/usr/bin/env node
import { cpSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workerDir = path.join(root, 'worker');

await build({
  entryPoints: [path.join(workerDir, 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  packages: 'external',
  tsconfig: path.join(root, 'tsconfig.json'),
  outfile: path.join(workerDir, 'worker.mjs'),
  banner: {
    js: [
      "import { createRequire } from 'node:module';",
      "import { fileURLToPath } from 'node:url';",
      'const require = createRequire(import.meta.url);',
      'const __filename = fileURLToPath(import.meta.url);',
      "const __dirname = fileURLToPath(new URL('.', import.meta.url));",
    ].join('\n'),
  },
  logLevel: 'warning',
});

const previewRuntimeDir = path.join(workerDir, 'preview-runtime');
mkdirSync(previewRuntimeDir, { recursive: true });
cpSync(
  path.join(
    root,
    'src',
    'modules',
    'render',
    'infrastructure',
    'preview-runtime',
    'mount.tsx',
  ),
  path.join(previewRuntimeDir, 'mount.tsx'),
);
