import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ForbiddenError } from '@/shared/errors';

/**
 * Resolves `relative` inside `root` and rejects anything that leaves the
 * project, including through symlinks. Every path the agent tools, the file
 * queries and the preview server touch goes through this helper.
 */
export const resolveInside = async (root: string, relative: string): Promise<string> => {
  if (relative.includes('\0')) {
    throw new ForbiddenError('The path contains an invalid character.');
  }
  if (path.isAbsolute(relative)) {
    throw new ForbiddenError('The path must be relative to the project.');
  }
  const rootReal = await fs.realpath(root);
  const target = path.normalize(path.join(rootReal, relative));
  ensureInside(rootReal, target);

  // The target may not exist yet (write_file). The nearest existing
  // ancestor must also stay inside after realpath.
  let probe = target;
  while (!existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  const probeReal = await fs.realpath(probe);
  ensureInside(rootReal, probeReal);
  return target;
};

/** Resolves `relative` inside `root`, requiring the target to already exist. */
export const resolveExistingInside = async (root: string, relative: string): Promise<string> => {
  const target = await resolveInside(root, relative);
  const real = await fs.realpath(target);
  const rootReal = await fs.realpath(root);
  ensureInside(rootReal, real);
  return real;
};

const ensureInside = (rootReal: string, candidate: string): void => {
  const rel = path.relative(rootReal, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel) || rel === '') {
    if (rel === '') return; // the root itself
    throw new ForbiddenError('The path escapes the project folder.');
  }
};
