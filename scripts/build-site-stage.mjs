// Builds the ZCode Sites stage for the AI Remotion Studio.
//
// Usage: node scripts/build-site-stage.mjs [--url https://<public-origin>]
//
// What ends up in .zcode-site/stage (becomes /app in the cloud):
//   server.js + node_modules/  — Next.js standalone build (web app, port 3000)
//   .next/static, public/      — client assets
//   drizzle/                    — SQLite migrations (applied at boot)
//   worker/worker.js            — the job worker + preview origin, bundled by
//                                esbuild with native/runtime-binary packages
//                                kept external and installed for linux x64
//   start.sh                    — starts both processes (worker backgrounded)
//
// The build runs with PREVIEW_PROXY=1 PREVIEW_ORIGIN='' so the client uses
// relative /p/* preview URLs, which next.config rewrites to the worker's
// preview server on 127.0.0.1:3057 — one public port for everything.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const stage = path.join(root, '.zcode-site', 'stage');
const siteUrl = process.argv.includes('--url')
  ? process.argv[process.argv.indexOf('--url') + 1]
  : 'http://localhost:3000';

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: 'inherit', cwd: root, ...opts });

// 1. Fresh stage, then the standalone Next build in single-origin mode.
fs.rmSync(stage, { recursive: true, force: true });
console.log('>> next build (standalone, PREVIEW_PROXY=1)…');
run('npx', ['-y', 'pnpm', 'build'], {
  env: { ...process.env, PREVIEW_PROXY: '1', PREVIEW_ORIGIN: '' },
});

// 2. Copy the standalone output and the assets it expects around it.
const standalone = path.join(root, '.next', 'standalone');
fs.cpSync(standalone, stage, { recursive: true });
// The standalone output's node_modules is a pnpm symlink forest whose links
// point to absolute sandbox paths. They do not exist at /app in the cloud,
// so rewrite every absolute link to a relative path inside the stage.
const rewritten = [];
const rewriteLinks = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) rewriteLinks(abs);
    else if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(abs);
      if (path.isAbsolute(target)) {
        const inside = path.join(stage, path.relative(standalone, target));
        if (!fs.existsSync(inside)) throw new Error(`symlink target missing in stage: ${target}`);
        fs.rmSync(abs);
        fs.symlinkSync(path.relative(path.dirname(abs), inside), abs);
        rewritten.push(path.relative(stage, abs));
      }
    }
  }
};
rewriteLinks(stage);
console.log('>> rewrote %d absolute symlinks to stage-relative', rewritten.length);
fs.cpSync(path.join(root, '.next', 'static'), path.join(stage, '.next', 'static'), {
  recursive: true,
});
if (fs.existsSync(path.join(root, 'public'))) {
  fs.cpSync(path.join(root, 'public'), path.join(stage, 'public'), { recursive: true });
}
// createDatabase() resolves ./drizzle from the process cwd (= stage root).
fs.cpSync(path.join(root, 'drizzle'), path.join(stage, 'drizzle'), { recursive: true });

// The standalone output copies the project's full package.json; its
// dependencies are not needed at runtime (everything resolves through
// node_modules paths directly) and the package check would demand all of
// them be installed. Ship a minimal manifest instead.
fs.writeFileSync(
  path.join(stage, 'package.json'),
  JSON.stringify({ name: 'ai-remotion-studio', version: '0.1.0', private: true }, null, 2) + '\n',
);

// 3. Bundle the worker: everything inlined except native binaries and the
//    esbuild binary @remotion/bundler drives. The Copilot SDK is replaced by
//    a stub — its native runtime is a >160 MB binary that blows the package
//    limit, and Copilot can never be used on this deployment anyway (GitHub
//    OAuth is not configured). The stub throws only when actually called.
const versions = {
  'better-sqlite3': '13.2.0',
  esbuild: '0.28.2',
  // Decodes uploaded audio for waveforms; its @audio/* codec packages are
  // lazily required, so the whole tree must be present at runtime.
  'audio-decode': '3.12.0',
  // The job queue ships its drizzle migrations next to its module file and
  // resolves them relative to import.meta.url — bundling it breaks that.
  liteque: '0.10.0',
  // Pulled in by @remotion/bundler; loads its native binary via a relative
  // require, so it must be a real package in the worker's node_modules.
  lightningcss: '1.33.0',
};
const externals = [...Object.keys(versions), '@audio/*'];
const copilotStubPlugin = {
  name: 'stub-copilot-sdk',
  setup(b) {
    const stub = `
const unavailable = () => { throw new Error('The Copilot SDK is not bundled in this deployment.'); };
export const CopilotClient = class { constructor() { unavailable(); } };
export const CopilotSession = class { constructor() { unavailable(); } };
export const defineTool = () => unavailable();
export const listCopilotModels = async () => unavailable();`;
    b.onResolve({ filter: /^@github\/copilot-sdk$/ }, () => ({
      path: 'copilot-sdk-stub',
      namespace: 'copilot-stub',
    }));
    b.onLoad({ filter: /.*/, namespace: 'copilot-stub' }, () => ({
      contents: stub,
      loader: 'js',
    }));
  },
};
console.log('>> bundling worker (externals: %s)…', externals.join(', '));
await build({
  entryPoints: [path.join(root, 'worker', 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  outfile: path.join(stage, 'worker', 'worker.js'),
  external: externals,
  plugins: [copilotStubPlugin],
  minify: true,
  legalComments: 'none',
  banner: {
    // CJS globals that bundled packages still reference: provide require plus
    // the __filename/__dirname shims esbuild does not inject for ESM output.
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
fs.writeFileSync(
  path.join(stage, 'worker', 'package.json'),
  JSON.stringify(
    { name: 'ai-remotion-studio-worker', private: true, type: 'module', dependencies: versions },
    null,
    2,
  ) + '\n',
);

// 4. Install the worker's externals for linux x64 (this machine's platform —
//    the target platform — so the binaries are the right ones).
console.log('>> installing worker externals…');
run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock'], {
  cwd: path.join(stage, 'worker'),
});

// 4.5 liteque ships its drizzle migrations next to its module file and
// resolves them relative to import.meta.url. Neither Next's file tracing nor
// bundling copies that data folder, so patch every liteque copy in the stage.
{
  const store = path.join(root, 'node_modules', '.pnpm');
  const litequeStoreDir = fs.readdirSync(store).find((d) => /^liteque@/.test(d));
  const from = path.join(store, litequeStoreDir, 'node_modules', 'liteque', 'dist', 'drizzle');
  if (!fs.existsSync(from)) throw new Error('liteque migrations not found in local node_modules');
  const patched = [];
  const findLiteque = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (!entry.isDirectory() || entry.name === '.bin') continue;
      if (entry.name === 'dist' && /^liteque/.test(path.basename(path.dirname(abs)))) {
        fs.cpSync(from, path.join(abs, 'drizzle'), { recursive: true });
        patched.push(path.relative(stage, path.dirname(abs)));
      } else {
        findLiteque(abs);
      }
    }
  };
  findLiteque(stage);
  console.log('>> patched liteque migrations into %d copies: %s', patched.length, patched.join(', '));
}

// 4.6 The preview and generation pipeline runs at runtime against the app's
// own toolchain: mount.tsx (bundled by the preview builder via an absolute
// cwd path) and the scene runtime packages (react, remotion, @remotion/*),
// which scene code resolves through each project's node_modules symlink →
// this stage's node_modules. Neither is part of the standalone trace.
fs.cpSync(
  path.join(root, 'src', 'modules', 'render', 'infrastructure', 'preview-runtime', 'mount.tsx'),
  path.join(stage, 'src', 'modules', 'render', 'infrastructure', 'preview-runtime', 'mount.tsx'),
  { recursive: true },
);
{
  const store = path.join(root, 'node_modules', '.pnpm');
  // Roots + their dependency closure (all pure JS, resolved from the store).
  const scenePackages = [
    'react',
    'react-dom',
    'remotion',
    '@remotion/player',
    '@remotion/shapes',
    '@remotion/transitions',
    '@remotion/paths',
    '@remotion/noise',
    '@remotion/motion-blur',
    'simplex-noise',
    '@types/react',
    '@types/react-dom',
    'csstype',
  ];
  const copied = [];
  const copyPkg = (name) => {
    const dest = path.join(stage, 'node_modules', name);
    // A real dir from this loop is final; a symlink is the standalone trace's
    // PARTIAL copy of the package (e.g. react without jsx-runtime.js), which
    // the scene toolchain cannot use — replace it with the full package.
    if (fs.existsSync(dest) && !fs.lstatSync(dest).isSymbolicLink()) return;
    const dir = fs
      .readdirSync(store)
      .find((d) => d.startsWith(`${name.replace('/', '+')}@`) || d === name);
    if (!dir) throw new Error(`scene runtime package not found: ${name}`);
    const pkgRoot = path.join(store, dir, 'node_modules', name);
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
    fs.rmSync(dest, { force: true, recursive: true });
    fs.cpSync(pkgRoot, dest, { recursive: true, dereference: true });
    copied.push(`${name}@${pkg.version}`);
    for (const dep of Object.keys(pkg.dependencies ?? {})) copyPkg(dep);
  };
  for (const name of scenePackages) copyPkg(name);
  console.log('>> scene runtime packages: %s', copied.join(', '));
}

// 5. start.sh with the public origin baked in.
let startSh = fs.readFileSync(path.join(root, 'scripts', 'site-start.sh'), 'utf8');
startSh = startSh.replaceAll('__SITE_URL__', siteUrl);
fs.writeFileSync(path.join(stage, 'start.sh'), startSh.replace(/\r\n/g, '\n'));
fs.chmodSync(path.join(stage, 'start.sh'), 0o755);

// 6. Prune native binaries for other platforms (the deploy check rejects
//    them anyway, and they only add weight). .node files for darwin/win32/
//    arm64 go; linux x64 stays.
const pruned = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '.bin') continue;
      walk(abs);
    } else if (entry.name.endsWith('.node')) {
      const out = spawnSync('file', ['-b', abs], { encoding: 'utf8' }).stdout ?? '';
      const foreign = !/ELF 64-bit.*x86-64/.test(out) || /arm64|ARM aarch64/.test(out);
      if (foreign) pruned.push(path.relative(stage, abs));
    }
  }
};
walk(stage);
for (const f of pruned) fs.rmSync(path.join(stage, f));

// 6.5 No symlink may point outside the stage: absolute sandbox paths do not
// exist at /app in the cloud, and dangling links fail the package check.
{
  const bad = [];
  const scanLinks = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory() && entry.name !== '.bin') scanLinks(abs);
      else if (entry.isSymbolicLink()) {
        const target = fs.readlinkSync(abs);
        if (path.isAbsolute(target) || !fs.existsSync(abs)) bad.push(`${path.relative(stage, abs)} -> ${target}`);
      }
    }
  };
  scanLinks(stage);
  if (bad.length > 0) {
    console.error('!! symlinks escaping the stage:\n' + bad.join('\n'));
    process.exit(1);
  }
}

// 7. No .env may ship (the deploy refuses it), and no local data.
for (const f of ['.env', '.env.local', '.env.production']) {
  fs.rmSync(path.join(stage, f), { force: true });
}
fs.rmSync(path.join(stage, 'data'), { recursive: true, force: true });

// 8. Report against the package contract: ≤200 MB packed, ≤400 MB unpacked,
//    ≤20000 files, ≤25 MB per file.
let bytes = 0;
let files = 0;
let largest = { size: 0, file: '' };
const measure = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) measure(abs);
    else {
      const s = fs.statSync(abs).size;
      bytes += s;
      files += 1;
      if (s > largest.size) largest = { size: s, file: path.relative(stage, abs) };
    }
  }
};
measure(stage);
console.log(
  '>> stage ready: %d files, %d MB unpacked (limit 400 MB / 20000 files), largest file %s (%d MB), pruned %d foreign binaries',
  files,
  (bytes / 1024 / 1024).toFixed(1),
  largest.file,
  (largest.size / 1024 / 1024).toFixed(1),
  pruned.length,
);
