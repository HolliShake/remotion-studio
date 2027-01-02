#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = process.cwd();
const standaloneDir = path.join(root, '.next', 'standalone');
if (!existsSync(path.join(standaloneDir, 'server.js'))) {
  throw new Error('The standalone Next.js server was not produced by the build.');
}

const staticDir = path.join(root, '.next', 'static');
if (existsSync(staticDir)) {
  cpSync(staticDir, path.join(standaloneDir, '.next', 'static'), {
    recursive: true,
    force: true,
  });
}

const publicDir = path.join(root, 'public');
if (existsSync(publicDir)) {
  cpSync(publicDir, path.join(standaloneDir, 'public'), {
    recursive: true,
    force: true,
  });
}

const serverDir = path.join(standaloneDir, '.next', 'server');
const standaloneNodeModules = path.join(standaloneDir, 'node_modules');
const resolveFromServer = createRequire(path.join(serverDir, 'chunks', 'turbopack-external-probe.cjs'));
const pending = [serverDir];
const externalAliases = new Map();
while (pending.length > 0) {
  const directory = pending.pop();
  if (!directory) continue;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      pending.push(file);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/(require|\.y|import)\(["']([^"']+-[a-f0-9]{16})["']\)/g)) {
        const alias = match[2];
        const methods = externalAliases.get(alias) ?? new Set();
        methods.add(match[1] === 'require' ? 'require' : 'import');
        externalAliases.set(alias, methods);
      }
    }
  }
}

for (const [alias, methods] of externalAliases) {
  const match = alias.match(/^((?:@[^/]+\/)?[^/]+)-[a-f0-9]{16}$/);
  if (!match) throw new Error(`Unsupported Turbopack external module alias: ${alias}`);
  const packageName = match[1];
  const aliasDir = path.join(standaloneNodeModules, alias);
  if (existsSync(aliasDir)) continue;

  if (!existsSync(path.join(standaloneNodeModules, packageName))) {
    throw new Error(
      `Turbopack external alias "${alias}" has no matching package "${packageName}" in standalone output.`,
    );
  }
  if (methods.has('require')) {
    try {
      resolveFromServer.resolve(packageName);
    } catch (error) {
      throw new Error(
        `Turbopack external alias "${alias}" cannot resolve "${packageName}" as CommonJS in standalone output.`,
        { cause: error },
      );
    }
  }

  mkdirSync(aliasDir, { recursive: true });
  const exports = {};
  if (methods.has('import')) {
    exports.import = './index.mjs';
    writeFileSync(
      path.join(aliasDir, 'index.mjs'),
      `export * from ${JSON.stringify(packageName)};\n`,
    );
  }
  if (methods.has('require')) {
    exports.require = './index.cjs';
    writeFileSync(
      path.join(aliasDir, 'index.cjs'),
      `module.exports = require(${JSON.stringify(packageName)});\n`,
    );
  }
  writeFileSync(path.join(aliasDir, 'package.json'), JSON.stringify({ name: alias, exports: { '.': exports } }));
}
