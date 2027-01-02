#!/usr/bin/env node
import { cpSync, existsSync } from 'node:fs';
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
