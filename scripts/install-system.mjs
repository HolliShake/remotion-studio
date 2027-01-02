#!/usr/bin/env node
import {
  chmodSync,
  chownSync,
  cpSync,
  existsSync,
  lchownSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';

// npm runs the "install" script for npm install/ci too. Only an explicit
// `npm run install` has npm_command=run and should perform the system setup.
if (process.env.npm_lifecycle_event === 'install' && process.env.npm_command !== 'run') {
  process.stdout.write(
    'Skipping system installation during npm dependency setup. Run `npm run install` to install Remotion Studio.\n',
  );
  process.exit(0);
}

const platform = process.platform;
const isWindows = platform === 'win32';
const sourceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const currentUser = isWindows ? os.userInfo().username : process.env.USER || os.userInfo().username;
const runningAsRoot = !isWindows && process.getuid?.() === 0;
const installUser =
  process.env.REMOTIONSTUDIO_USER || (runningAsRoot ? process.env.SUDO_USER : currentUser);

const fail = (message) => {
  process.stderr.write(`Remotion Studio installer: ${message}\n`);
  process.exit(1);
};

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(
    [
      'Remotion Studio installer',
      '',
      'Usage: node scripts/install-system.mjs',
      '',
      'macOS/Linux: run normally for a per-user install, or with sudo for a shared install.',
      'Windows: run in PowerShell for a per-user install; open a new terminal afterward.',
      'The installer creates a production build and defaults the app to port 3210.',
      '',
    ].join('\n'),
  );
  process.exit(0);
}

const getAccount = (username) => {
  if (isWindows) {
    return {
      username,
      home: process.env.USERPROFILE || os.homedir(),
    };
  }

  if (!username) fail('Could not determine the account that should own the studio.');
  if (!runningAsRoot && username !== currentUser) {
    fail(
      'Use sudo to install for a different account, or omit REMOTIONSTUDIO_USER to install for yourself.',
    );
  }
  if (username === currentUser) {
    return {
      username,
      uid: process.getuid(),
      gid: process.getgid(),
      home: os.homedir(),
    };
  }

  let uid;
  let gid;
  let home;
  try {
    uid = Number(execFileSync('id', ['-u', username], { encoding: 'utf8' }).trim());
    gid = Number(execFileSync('id', ['-g', username], { encoding: 'utf8' }).trim());
  } catch {
    fail(`Install user '${username}' does not exist.`);
  }

  if (platform === 'darwin') {
    try {
      const record = execFileSync(
        'dscl',
        ['.', '-read', `/Users/${username}`, 'NFSHomeDirectory'],
        {
          encoding: 'utf8',
        },
      );
      home = record.trim().split(/\s+/).slice(1).join(' ');
    } catch {
      home = path.join('/Users', username);
    }
  } else {
    try {
      const record = execFileSync('getent', ['passwd', username], { encoding: 'utf8' });
      home = record.trim().split(':')[5];
    } catch {
      home = path.join('/home', username);
    }
  }

  return { username, uid, gid, home };
};

const account = getAccount(installUser);
if (
  isWindows &&
  process.env.REMOTIONSTUDIO_USER &&
  process.env.REMOTIONSTUDIO_USER !== currentUser
) {
  fail(
    'Windows installs are per-user; run the installer as the account that should own Remotion Studio.',
  );
}
if (!account.username || account.username === 'root') {
  fail(
    'Do not install the running service as root. Run as your user, or use sudo from your user account.',
  );
}

const defaultInstallDir = isWindows
  ? path.join(
      process.env.LOCALAPPDATA || path.join(account.home, 'AppData', 'Local'),
      'Programs',
      'RemotionStudio',
    )
  : runningAsRoot
    ? '/opt/remotionstudio'
    : path.join(account.home, '.local', 'share', 'remotionstudio');
const installDir = path.resolve(process.env.REMOTIONSTUDIO_INSTALL_DIR || defaultInstallDir);
const defaultBinDir = isWindows
  ? path.join(installDir, 'bin')
  : runningAsRoot
    ? '/usr/local/bin'
    : path.join(account.home, '.local', 'bin');
const binDir = path.resolve(process.env.REMOTIONSTUDIO_BIN_DIR || defaultBinDir);

const isInside = (parent, child) => {
  const relative = path.relative(parent, child);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
};
if (isInside(sourceDir, installDir) || isInside(installDir, sourceDir)) {
  fail('The install directory must be separate from the source checkout.');
}

const nodeVersion = process.versions.node.split('.').map(Number);
if (nodeVersion[0] < 20 || (nodeVersion[0] === 20 && nodeVersion[1] < 19)) {
  fail(`Node.js 20.19 or newer is required (found ${process.versions.node}).`);
}
if (!existsSync(path.join(sourceDir, 'package-lock.json'))) {
  fail('Run this installer from the app source tree with package-lock.json present.');
}

const buildInputDirectories = new Set(['src', 'worker', 'drizzle', 'public', 'scripts', 'bin']);
const buildInputFiles = new Set([
  'package.json',
  'package-lock.json',
  'next.config.ts',
  'next-env.d.ts',
  'tsconfig.json',
  'postcss.config.mjs',
  'eslint.config.mjs',
  'bin/remotionstudio.mjs',
  'scripts/build-worker.mjs',
  'scripts/install-system.mjs',
  'scripts/prepare-standalone.mjs',
  'scripts/qvac-tts-worker.mjs',
]);
const shouldCopyBuildInput = (entry) => {
  const relative = path.relative(sourceDir, entry);
  if (!relative) return true;
  if (buildInputFiles.has(relative)) return true;
  if (buildInputDirectories.has(relative)) return true;
  return buildInputDirectories.has(relative.split(path.sep)[0]);
};

const updateEnvValue = (contents, key, value, shouldReplace = () => false) => {
  const pattern = new RegExp(`^${key}=(.*)$`, 'm');
  const match = contents.match(pattern);
  if (!match) return `${contents.trimEnd()}\n${key}=${value}\n`;
  const current = match[1] ?? '';
  if (!shouldReplace(current)) return contents;
  return contents.replace(pattern, `${key}=${value}`);
};
const readEnvValue = (contents, key) => contents.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1] ?? '';
const setLocalUrlPort = (contents, key, port, defaults) =>
  updateEnvValue(
    contents,
    key,
    `http://localhost:${port}`,
    (value) =>
      defaults.includes(value) ||
      value === '' ||
      /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(value),
  );

mkdirSync(installDir, { recursive: true });

const configFile = path.join(installDir, '.env.production');
if (!existsSync(configFile)) {
  const sourceConfigFile = path.join(sourceDir, '.env.production');
  if (existsSync(sourceConfigFile)) {
    writeFileSync(configFile, readFileSync(sourceConfigFile), { mode: 0o600 });
  } else {
    const secret = (await import('node:crypto')).randomBytes(48).toString('base64url');
    const dataDir = path.join(installDir, 'data');
    writeFileSync(
      configFile,
      [
        '# Remotion Studio system installation. Keep this file private.',
        'NODE_ENV=production',
        'PORT=3210',
        `DATABASE_PATH=${path.join(dataDir, 'studio.db')}`,
        `WORKSPACE_ROOT=${path.join(dataDir, 'workspace')}`,
        `BETTER_AUTH_SECRET=${secret}`,
        'BETTER_AUTH_URL=http://localhost:3210',
        'ALLOW_SIGNUP=true',
        'PREVIEW_PORT=3211',
        'PREVIEW_ORIGIN=http://localhost:3211',
        'LOG_LEVEL=info',
        '',
      ].join('\n'),
      { mode: 0o600 },
    );
  }
}

let config = readFileSync(configFile, 'utf8');
const sourceConfigFile = path.join(sourceDir, '.env.production');
if (existsSync(sourceConfigFile)) {
  const sourceValues = parseEnv(readFileSync(sourceConfigFile, 'utf8'));
  for (const [key, value] of Object.entries(sourceValues)) {
    if (!value.trim() || parseEnv(config)[key]?.trim()) continue;
    const formattedValue = /^[A-Za-z0-9_./:@-]+$/.test(value) ? value : JSON.stringify(value);
    config = updateEnvValue(config, key, formattedValue, () => true);
  }
}
let port = readEnvValue(config, 'PORT');
if (!port || port === '3000') {
  port = '3210';
  config = updateEnvValue(config, 'PORT', port, () => true);
}
let previewPort = readEnvValue(config, 'PREVIEW_PORT');
if (!previewPort || previewPort === port) {
  previewPort = '3211';
  config = updateEnvValue(config, 'PREVIEW_PORT', previewPort, () => true);
}
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
  fail(`Invalid PORT in ${configFile}. Use an integer from 1 to 65535.`);
}
if (
  !/^\d+$/.test(previewPort) ||
  Number(previewPort) < 1 ||
  Number(previewPort) > 65535 ||
  Number(previewPort) === Number(port)
) {
  fail(
    `Invalid or conflicting PREVIEW_PORT in ${configFile}. Use a different integer from 1 to 65535.`,
  );
}
config = setLocalUrlPort(config, 'BETTER_AUTH_URL', port, ['http://localhost:3000']);
config = setLocalUrlPort(config, 'PREVIEW_ORIGIN', previewPort, ['http://localhost:3057']);
if (readEnvValue(config, 'BETTER_AUTH_SECRET').length < 32) {
  const secret = (await import('node:crypto')).randomBytes(48).toString('base64url');
  config = updateEnvValue(config, 'BETTER_AUTH_SECRET', secret, () => true);
}
writeFileSync(configFile, config, { mode: 0o600 });
if (!isWindows) chmodSync(configFile, 0o600);

const chownTree = (target) => {
  const entries = readdirSync(target, { withFileTypes: true });
  for (const entry of entries) {
    const child = path.join(target, entry.name);
    if (entry.isSymbolicLink()) {
      lchownSync(child, account.uid, account.gid);
    } else if (entry.isDirectory()) {
      chownTree(child);
      chownSync(child, account.uid, account.gid);
    } else {
      chownSync(child, account.uid, account.gid);
    }
  }
  chownSync(target, account.uid, account.gid);
};

const npmEnvironment = {
  ...process.env,
  ...parseEnv(readFileSync(configFile, 'utf8')),
  HOME: account.home,
  USER: account.username,
  LOGNAME: account.username,
  INSTALL_DIR: installDir,
};
let buildDir = mkdtempSync(path.join(os.tmpdir(), 'remotionstudio-build-'));
process.on('exit', () => {
  if (buildDir) rmSync(buildDir, { recursive: true, force: true });
});
cpSync(sourceDir, buildDir, {
  recursive: true,
  force: true,
  filter: shouldCopyBuildInput,
});
writeFileSync(path.join(buildDir, '.env.production'), config, { mode: 0o600 });
if (runningAsRoot) chownTree(buildDir);

const npmExecutable = isWindows ? 'npm.cmd' : 'npm';
const runNpm = (args, environment = npmEnvironment, cwd = installDir) => {
  const result = spawnSync(npmExecutable, args, {
    cwd,
    env: environment,
    stdio: 'inherit',
    shell: isWindows,
    ...(runningAsRoot ? { uid: account.uid, gid: account.gid } : {}),
  });
  if (result.error) fail(`Could not run npm: ${result.error.message}`);
  if (result.status !== 0)
    fail(
      `npm ${args.join(' ')} failed${result.status === null ? '' : ` (exit ${result.status})`}.`,
    );
};

process.stdout.write(`Installing Remotion Studio under ${installDir}...\n`);
runNpm(['ci', '--include=dev'], npmEnvironment, buildDir);
runNpm(['run', 'build'], npmEnvironment, buildDir);
runNpm(['exec', '--', 'node', 'scripts/build-worker.mjs'], npmEnvironment, buildDir);

const standaloneDir = path.join(buildDir, '.next', 'standalone');
const standaloneServer = path.join(standaloneDir, 'server.js');
if (!existsSync(standaloneServer)) {
  fail('The standalone Next.js server was not produced by the production build.');
}
for (const envFile of ['.env', '.env.production']) {
  rmSync(path.join(standaloneDir, envFile), { force: true });
}
rmSync(path.join(standaloneDir, 'data'), { recursive: true, force: true });
runNpm(
  ['prune', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
  npmEnvironment,
  buildDir,
);

const sourcePackage = JSON.parse(readFileSync(path.join(buildDir, 'package.json'), 'utf8'));
const runtimePackage = {
  name: sourcePackage.name,
  version: sourcePackage.version,
  private: true,
};
const preservedInstallEntries = new Set(['data', '.env.production']);
for (const entry of readdirSync(installDir)) {
  if (!preservedInstallEntries.has(entry)) {
    rmSync(path.join(installDir, entry), { recursive: true, force: true });
  }
}

const copyRuntimeEntry = (relativePath) => {
  const source = path.join(buildDir, relativePath);
  const destination = path.join(installDir, relativePath);
  mkdirSync(path.dirname(destination), { recursive: true });
  cpSync(source, destination, { recursive: true, force: true });
};
copyRuntimeEntry('.next/BUILD_ID');
copyRuntimeEntry('.next/standalone');
copyRuntimeEntry('node_modules');
copyRuntimeEntry('drizzle');
copyRuntimeEntry('worker/worker.mjs');
copyRuntimeEntry('worker/preview-runtime/mount.tsx');
copyRuntimeEntry('scripts/qvac-tts-worker.mjs');
copyRuntimeEntry('bin/remotionstudio.mjs');
writeFileSync(
  path.join(installDir, 'package.json'),
  `${JSON.stringify(runtimePackage, null, 2)}\n`,
);
writeFileSync(
  path.join(installDir, '.next', 'standalone', 'package.json'),
  `${JSON.stringify(runtimePackage, null, 2)}\n`,
);
rmSync(buildDir, { recursive: true, force: true });
buildDir = undefined;
if (runningAsRoot) chownTree(installDir);

const launcher = path.join(installDir, 'bin', 'remotionstudio.mjs');
if (!existsSync(launcher)) fail('The launcher file is missing from the installed source.');
mkdirSync(binDir, { recursive: true });
if (isWindows) {
  const commandShim = path.join(binDir, 'remotionstudio.cmd');
  if (
    existsSync(commandShim) &&
    !readFileSync(commandShim, 'utf8').includes('remotionstudio.mjs')
  ) {
    fail(`${commandShim} already exists and does not look like a Remotion Studio launcher.`);
  }
  const commandLauncher = launcher.replaceAll('%', '%%');
  const shimContents = `@echo off\r\nnode "${commandLauncher}" %*\r\n`;
  writeFileSync(commandShim, shimContents, 'utf8');
  const powershell = `$bin = '${binDir.replaceAll("'", "''")}'; $current = [Environment]::GetEnvironmentVariable('Path', 'User'); $items = @($current -split ';' | Where-Object { $_ }); if ($items -notcontains $bin) { [Environment]::SetEnvironmentVariable('Path', (($items + $bin) -join ';'), 'User') }`;
  const pathUpdate = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', powershell],
    {
      env: process.env,
      stdio: 'inherit',
    },
  );
  if (pathUpdate.error || pathUpdate.status !== 0) {
    fail(
      'Could not add the launcher directory to the Windows user PATH. Add it manually: ' + binDir,
    );
  }
} else {
  chmodSync(launcher, 0o755);
  const commandLink = path.join(binDir, 'remotionstudio');
  const existingLink = lstatSyncSafe(commandLink);
  if (existsSync(commandLink) || existingLink) {
    const existingIsLink = existingLink?.isSymbolicLink();
    if (!existingIsLink || path.basename(readlinkSync(commandLink)) !== 'remotionstudio.mjs') {
      fail(`${commandLink} already exists and does not look like a Remotion Studio launcher.`);
    }
    rmSync(commandLink);
  }
  symlinkSync(launcher, commandLink);
  if (runningAsRoot) chownSync(binDir, 0, 0);
}

process.stdout.write('\nRemotion Studio installation complete.\n');
process.stdout.write(`App URL: http://localhost:${port}\n`);
process.stdout.write('Run `remotionstudio start` to start the web app and worker.\n');
process.stdout.write('The command runs in the foreground; press Ctrl-C to stop both processes.\n');
if (isWindows) {
  process.stdout.write('Open a new terminal for the updated user PATH to take effect.\n');
} else if (!runningAsRoot && !process.env.PATH?.split(path.delimiter).includes(binDir)) {
  process.stdout.write(`Add ${binDir} to your PATH if the command is not found.\n`);
}

function lstatSyncSafe(filePath) {
  try {
    return lstatSync(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
