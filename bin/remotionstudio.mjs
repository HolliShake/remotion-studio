#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const thisFile = realpathSync(fileURLToPath(import.meta.url));
const appRoot = path.dirname(path.dirname(thisFile));
const configFile = path.join(appRoot, '.env.production');

try {
  process.loadEnvFile(configFile);
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

const usage = `Remotion Studio system launcher

Usage:
  remotionstudio start
  remotionstudio --help
  remotionstudio --version

start runs the production web server and background worker together in the foreground.
Press Ctrl-C to stop both. The installed default URL is http://localhost:3210.
`;

const command = process.argv[2];
if (command === '--help' || command === '-h' || command === undefined) {
  process.stdout.write(usage);
  process.exit(0);
}
if (command === '--version' || command === '-v') {
  const { version } = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
  process.stdout.write(`${version}\n`);
  process.exit(0);
}
if (command !== 'start') {
  process.stderr.write(`Unknown command: ${command}\n\n${usage}`);
  process.exit(2);
}

if (process.getuid?.() === 0) {
  process.stderr.write(
    'Do not run Remotion Studio as root. Install with sudo if needed, then run `remotionstudio start` as the installation owner without sudo.\n',
  );
  process.exit(1);
}

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 20 || (major === 20 && minor < 19)) {
  process.stderr.write('Remotion Studio requires Node.js 20.19 or newer.\n');
  process.exit(1);
}

const port = process.env.PORT ?? '3210';
const previewPort = process.env.PREVIEW_PORT ?? '3211';
const host = process.env.REMOTIONSTUDIO_HOST ?? '127.0.0.1';
const standaloneServer = path.join(appRoot, '.next', 'standalone', 'server.js');
const tsxBin = path.join(appRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');

if (!existsSync(path.join(appRoot, '.next', 'BUILD_ID'))) {
  process.stderr.write(
    'The production build is missing. Reinstall the app or run npm run build in the installation directory.\n',
  );
  process.exit(1);
}
if (!existsSync(standaloneServer)) {
  process.stderr.write('The standalone Next.js server is missing. Re-run the system installer.\n');
  process.exit(1);
}
if (!existsSync(tsxBin)) {
  process.stderr.write('Application dependencies are missing. Re-run the system installer.\n');
  process.exit(1);
}
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
  process.stderr.write(`Invalid PORT: ${port}\n`);
  process.exit(1);
}
if (!/^\d+$/.test(previewPort) || Number(previewPort) < 1 || Number(previewPort) > 65535) {
  process.stderr.write(`Invalid PREVIEW_PORT: ${previewPort}\n`);
  process.exit(1);
}
if (port === previewPort) {
  process.stderr.write('PORT and PREVIEW_PORT must be different.\n');
  process.exit(1);
}

process.stdout.write(
  `Starting Remotion Studio at http://localhost:${port} (preview port ${previewPort})\n`,
);

const children = [
  spawn(process.execPath, [tsxBin, 'worker/index.ts'], {
    cwd: appRoot,
    env: process.env,
    stdio: 'inherit',
  }),
  spawn(process.execPath, [standaloneServer], {
    cwd: appRoot,
    env: { ...process.env, HOSTNAME: host },
    stdio: 'inherit',
  }),
];

let stopping = false;
let exitCode = 0;
let remaining = children.length;
let forceStopTimer;

const stop = (code) => {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  for (const child of children) child.kill('SIGTERM');
  forceStopTimer = setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
  }, 10_000);
  forceStopTimer.unref();
};

for (const child of children) {
  child.once('error', (error) => {
    process.stderr.write(`Could not start a Remotion Studio process: ${error.message}\n`);
    stop(1);
  });
  child.once('close', (code, signal) => {
    remaining -= 1;
    if (!stopping) stop(code ?? (signal ? 1 : 0));
    if (remaining === 0) {
      clearTimeout(forceStopTimer);
      process.exitCode = exitCode;
    }
  });
}

process.once('SIGINT', () => stop(0));
process.once('SIGTERM', () => stop(0));
