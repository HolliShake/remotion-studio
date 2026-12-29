import fs from 'node:fs/promises';
import path from 'node:path';
import { glob } from 'tinyglobby';
import { simpleGit } from 'simple-git';
import { ForbiddenError } from '@/shared/errors';
import { env } from '@/env';
import { logger } from '@/server/logger';
import { resolveExistingInside, resolveInside } from '@/server/path-guard';
import type {
  FileWorkspace,
  RemotionSkillsInstaller,
  ScaffoldedProject,
  ScaffoldedScene,
} from '../application/ports';
import type { ProjectSceneView } from '../application/ports';
import { projectIndexTs, projectRootTsx } from '@/modules/timeline/domain/root-templates';
import type { SceneEntity } from '@/modules/scenes/domain/scene';

/** Must stay in sync with package.json (Remotion requires one exact version everywhere). */
const PINNED = {
  react: '19.3.1',
  remotion: '4.0.551',
  '@remotion/player': '4.0.551',
  '@remotion/transitions': '4.0.551',
  '@remotion/motion-blur': '4.0.551',
  '@remotion/noise': '4.0.551',
  '@remotion/paths': '4.0.551',
  '@remotion/shapes': '4.0.551',
  '@remotion/three': '4.0.551',
  '@react-three/fiber': '^9.8.2',
  three: '^0.188.0',
} as const;

const READABLE_EXTENSIONS = ['.ts', '.tsx', '.json'];
const ITEM_WRITABLE_EXTENSIONS = ['.ts', '.tsx', '.json', '.css'];
const REMOTION_MARKUP_SKILL_PATH = '.agents/skills/remotion-markup/SKILL.md';

const projectRoot = (userId: string, projectId: string): string =>
  path.resolve(env.WORKSPACE_ROOT, userId, projectId);

const sceneRoot = (projectAbsPath: string, sceneSlug: string): string =>
  path.join(projectAbsPath, 'scenes', sceneSlug);

const sceneSrc = (projectAbsPath: string, sceneSlug: string): string =>
  path.join(sceneRoot(projectAbsPath, sceneSlug), 'src');

const itemFolder = (projectAbsPath: string, sceneSlug: string, itemId: string): string =>
  path.join(sceneSrc(projectAbsPath, sceneSlug), 'items', itemId);

export const createFileWorkspace = (
  installRemotionSkills: RemotionSkillsInstaller,
): FileWorkspace => {
  const git = (cwd: string) =>
    simpleGit({
      baseDir: cwd,
      config: ['user.name=AI Remotion Studio', 'user.email=studio@localhost'],
    });

  const readInstalledRemotionMarkupSkill = async (
    projectAbsPath: string,
  ): Promise<string | undefined> => {
    try {
      const file = await resolveExistingInside(projectAbsPath, REMOTION_MARKUP_SKILL_PATH);
      const content = await fs.readFile(file, 'utf8');
      return /^version:\s*\S+/m.test(content) ? content : undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  };

  const ensureRemotionMarkupSkill = async (projectAbsPath: string): Promise<string> => {
    const existing = await readInstalledRemotionMarkupSkill(projectAbsPath);
    if (existing) return existing;

    await installRemotionSkills(projectAbsPath);
    const installed = await readInstalledRemotionMarkupSkill(projectAbsPath);
    if (!installed) {
      throw new Error(
        'The official Remotion skill installer completed without creating remotion-markup/SKILL.md.',
      );
    }
    return installed;
  };

  return {
    async readMemoryFile(projectAbsPath): Promise<string | null> {
      try {
        // resolveInside guards the path like every other workspace file.
        const file = await resolveInside(projectAbsPath, 'memory.md');
        return await fs.readFile(file, 'utf8');
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return null;
        throw error;
      }
    },

    async writeMemoryFile(projectAbsPath, content): Promise<void> {
      const file = await resolveInside(projectAbsPath, 'memory.md');
      await fs.writeFile(file, content, 'utf8');
    },

    async loadRemotionMarkupSkill(projectAbsPath): Promise<string> {
      return ensureRemotionMarkupSkill(projectAbsPath);
    },

    async readRemotionSkillFile(projectAbsPath, relativePath): Promise<string | undefined> {
      if (path.extname(relativePath) !== '.md') {
        throw new ForbiddenError('Only Markdown files from installed skills are readable.');
      }
      const skillsRoot = path.join(projectAbsPath, '.agents', 'skills');
      try {
        const file = await resolveExistingInside(skillsRoot, relativePath);
        const stat = await fs.stat(file);
        if (!stat.isFile()) return undefined;
        return await fs.readFile(file, 'utf8');
      } catch (error) {
        if (error instanceof ForbiddenError) throw error;
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    },

    async scaffoldProject(userId, projectId): Promise<ScaffoldedProject> {
      const projectAbsPath = projectRoot(userId, projectId);
      await fs.mkdir(path.join(projectAbsPath, 'assets'), { recursive: true });
      await fs.mkdir(path.join(projectAbsPath, 'scenes'), { recursive: true });
      // The workspace is itself one Remotion (+ three.js) project: the
      // dependencies cover everything generated item code may import.
      await fs.writeFile(
        path.join(projectAbsPath, 'package.json'),
        `${JSON.stringify(
          {
            name: `studio-project-${projectId.slice(0, 8)}`,
            private: true,
            dependencies: {
              react: PINNED.react,
              'react-dom': PINNED.react,
              remotion: PINNED.remotion,
              '@remotion/player': PINNED['@remotion/player'],
              '@remotion/transitions': PINNED['@remotion/transitions'],
              '@remotion/motion-blur': PINNED['@remotion/motion-blur'],
              '@remotion/noise': PINNED['@remotion/noise'],
              '@remotion/paths': PINNED['@remotion/paths'],
              '@remotion/shapes': PINNED['@remotion/shapes'],
              '@remotion/three': PINNED['@remotion/three'],
              '@react-three/fiber': PINNED['@react-three/fiber'],
              three: PINNED.three,
            },
          },
          null,
          2,
        )}\n`,
      );
      // CLI use from the project root: assets sit next to the entry, so the
      // project root doubles as the public dir for staticFile('assets/…').
      await fs.writeFile(
        path.join(projectAbsPath, 'remotion.config.ts'),
        [
          "import { Config } from '@remotion/cli/config';",
          '',
          "Config.setVideoImageFormat('jpeg');",
          'Config.setOverwriteOutput(true);',
          "Config.setPublicDir('./');",
          '',
        ].join('\n'),
      );
      // The project-level Remotion entry holds every scene as a composition view.
      await fs.mkdir(path.join(projectAbsPath, 'src'), { recursive: true });
      await fs.writeFile(
        path.join(projectAbsPath, 'src', 'Root.tsx'),
        projectRootTsx([], '../scenes/'),
      );
      await fs.writeFile(path.join(projectAbsPath, 'src', 'index.ts'), projectIndexTs());
      await fs.writeFile(
        path.join(projectAbsPath, 'pnpm-workspace.yaml'),
        "packages:\n  - 'scenes/*'\n",
      );
      await fs.writeFile(
        path.join(projectAbsPath, '.gitignore'),
        'node_modules\nrenders/\n.preview/\n.stills/\n',
      );
      await fs.writeFile(path.join(projectAbsPath, 'assets', '.gitkeep'), '');
      try {
        await ensureRemotionMarkupSkill(projectAbsPath);
      } catch (error) {
        await fs.rm(projectAbsPath, { recursive: true, force: true });
        throw error;
      }

      // Scenes resolve remotion/react from the studio's one shared
      // node_modules; a scene never needs its own install.
      await fs
        .symlink(path.resolve('node_modules'), path.join(projectAbsPath, 'node_modules'), 'dir')
        .catch(() => undefined);

      await git(projectAbsPath).init();
      await git(projectAbsPath)
        .add('.')
        .catch(() => undefined);
      await git(projectAbsPath)
        .commit('studio: project scaffolded')
        .catch((error) => logger.warn({ error }, 'git initial commit failed'));
      return { projectAbsPath };
    },

    async deleteProject(userId, projectId, projectAbsPath) {
      const expected = projectRoot(userId, projectId);
      if (path.resolve(projectAbsPath) !== path.resolve(expected)) {
        throw new ForbiddenError('The project folder does not match its owner.');
      }
      await fs.rm(projectRoot(userId, projectId), { recursive: true, force: true });
    },

    async writeProjectRoot(projectAbsPath, scenes): Promise<void> {
      // Register only scenes whose timeline sources exist on disk, so a
      // half-restored workspace still produces a loadable Root.
      const existing: ProjectSceneView[] = [];
      for (const scene of scenes) {
        const timeline = path.join(sceneSrc(projectAbsPath, scene.slug), 'timeline.generated.tsx');
        if (await fs.stat(timeline).catch(() => undefined)) existing.push(scene);
      }
      const rootReal = await fs.realpath(projectAbsPath);
      const rootFile = path.join(projectAbsPath, 'src', 'Root.tsx');
      ensureWithin(rootReal, rootFile);
      await fs.mkdir(path.join(projectAbsPath, 'src'), { recursive: true });
      await fs.writeFile(rootFile, projectRootTsx(existing, '../scenes/'), 'utf8');
      const indexFile = path.join(projectAbsPath, 'src', 'index.ts');
      if (!(await fs.stat(indexFile).catch(() => undefined))) {
        await fs.writeFile(indexFile, projectIndexTs(), 'utf8');
      }
    },

    async scaffoldScene(projectAbsPath, scene): Promise<ScaffoldedScene> {
      const root = sceneRoot(projectAbsPath, scene.slug);
      await fs.mkdir(path.join(root, 'src', 'items'), { recursive: true });
      await fs.writeFile(
        path.join(root, 'package.json'),
        `${JSON.stringify({ name: `scene-${scene.slug}`, private: true }, null, 2)}\n`,
      );
      await fs.writeFile(
        path.join(root, 'remotion.config.ts'),
        [
          "import { Config } from '@remotion/cli/config';",
          "Config.setVideoImageFormat('jpeg');",
          'Config.setOverwriteOutput(true);',
          '',
        ].join('\n'),
      );
      await fs.writeFile(
        path.join(root, 'src', 'index.ts'),
        [
          "import { registerRoot } from 'remotion';",
          "import { RemotionRoot } from './Root';",
          'registerRoot(RemotionRoot);',
          '',
        ].join('\n'),
      );
      await fs.writeFile(path.join(root, 'src', 'Root.tsx'), rootTsx(scene));
      await fs.writeFile(path.join(root, 'src', 'timeline.generated.tsx'), emptyTimeline());
      return { slug: scene.slug };
    },

    async deleteScene(projectAbsPath, scene) {
      const root = sceneRoot(projectAbsPath, scene.slug);
      if (!path.resolve(root).startsWith(path.resolve(projectAbsPath))) {
        throw new ForbiddenError('The scene folder escapes the project folder.');
      }
      await fs.rm(root, { recursive: true, force: true });
    },

    async listSceneFiles(projectAbsPath, sceneSlug) {
      const src = sceneSrc(projectAbsPath, sceneSlug);
      const files = await glob(['**/*'], {
        cwd: src,
        onlyFiles: true,
        dot: false,
        ignore: ['**/node_modules/**'],
      });
      return files.sort();
    },

    async readSceneFile(projectAbsPath, sceneSlug, relativePath) {
      if (!READABLE_EXTENSIONS.includes(path.extname(relativePath))) {
        throw new ForbiddenError('Only .ts, .tsx and .json files are readable.');
      }
      const src = sceneSrc(projectAbsPath, sceneSlug);
      try {
        const abs = await resolveExistingInside(src, relativePath);
        const stat = await fs.stat(abs);
        if (!stat.isFile()) return undefined;
        return await fs.readFile(abs, 'utf8');
      } catch (error) {
        if (error instanceof ForbiddenError) throw error;
        return undefined;
      }
    },

    async searchSceneFiles(projectAbsPath, sceneSlug, pattern) {
      const src = sceneSrc(projectAbsPath, sceneSlug);
      const files = (await this.listSceneFiles(projectAbsPath, sceneSlug)).filter((f) =>
        READABLE_EXTENSIONS.includes(path.extname(f)),
      );
      const hits: { path: string; line: number; text: string }[] = [];
      let regex: RegExp;
      try {
        regex = new RegExp(pattern, 'i');
      } catch {
        regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      }
      for (const file of files) {
        const content = await fs.readFile(path.join(src, file), 'utf8').catch(() => '');
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (line !== undefined && regex.test(line)) {
            hits.push({ path: file, line: i + 1, text: line.trim().slice(0, 200) });
            if (hits.length >= 100) return hits;
          }
        }
      }
      return hits;
    },

    async writeItemFile(projectAbsPath, sceneSlug, itemId, relativePath, content) {
      assertWritableItemPath(relativePath);
      const folder = itemFolder(projectAbsPath, sceneSlug, itemId);
      // The agent creates its folder on first write.
      await fs.mkdir(folder, { recursive: true });
      const abs = await resolveInside(folder, relativePath);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, 'utf8');
    },

    async createItemDirectory(projectAbsPath, sceneSlug, itemId, relativePath) {
      assertWritableItemPath(relativePath, true);
      const folder = itemFolder(projectAbsPath, sceneSlug, itemId);
      const abs = await resolveInside(folder, relativePath);
      await fs.mkdir(abs, { recursive: true });
    },

    async moveItemPath(projectAbsPath, sceneSlug, itemId, fromRelative, toRelative) {
      assertWritableItemPath(fromRelative);
      assertWritableItemPath(toRelative);
      const folder = itemFolder(projectAbsPath, sceneSlug, itemId);
      await fs.mkdir(folder, { recursive: true });
      const from = await resolveExistingInside(folder, fromRelative);
      const to = await resolveInside(folder, toRelative);
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.rename(from, to);
    },

    async deleteItemPath(projectAbsPath, sceneSlug, itemId, relativePath) {
      assertWritableItemPath(relativePath, true);
      const folder = itemFolder(projectAbsPath, sceneSlug, itemId);
      const abs = await resolveExistingInside(folder, relativePath);
      await fs.rm(abs, { recursive: true, force: true });
    },

    async deleteItemFolder(projectAbsPath, sceneSlug, itemId) {
      await fs.rm(itemFolder(projectAbsPath, sceneSlug, itemId), {
        recursive: true,
        force: true,
      });
    },

    async writeGeneratedSceneFile(projectAbsPath, sceneSlug, fileName, content) {
      const root = sceneRoot(projectAbsPath, sceneSlug);
      const abs = path.join(root, 'src', fileName);
      // The scene folder may legitimately not exist yet on a fresh scene
      // whose scaffold was interrupted — create it instead of crashing.
      await fs.mkdir(path.join(root, 'src'), { recursive: true });
      const rootReal = await fs.realpath(root);
      ensureWithin(rootReal, abs);
      await fs.writeFile(abs, content, 'utf8');
    },

    async readGeneratedTimeline(projectAbsPath, sceneSlug) {
      try {
        return await fs.readFile(
          path.join(sceneSrc(projectAbsPath, sceneSlug), 'timeline.generated.tsx'),
          'utf8',
        );
      } catch {
        return undefined;
      }
    },

    async itemEntryFileExists(projectAbsPath, sceneSlug, itemId) {
      try {
        await fs.access(path.join(itemFolder(projectAbsPath, sceneSlug, itemId), 'index.tsx'));
        return true;
      } catch {
        return false;
      }
    },

    async commitSnapshot(projectAbsPath, message) {
      const repo = git(projectAbsPath);
      await repo.add('.').catch(() => undefined);
      const status = await repo.status();
      if (status.isClean()) return;
      await repo.commit(message);
    },

    async restoreLastSnapshot(projectAbsPath) {
      const repo = git(projectAbsPath);
      const log = await repo.log().catch(() => undefined);
      if (!log || log.total === 0) {
        await repo.reset(['--hard']).catch(() => undefined);
        return;
      }
      await repo.reset(['--hard', 'HEAD']);
      await repo.clean('f', ['-d']);
    },

    async restoreItemSnapshot(projectAbsPath, sceneSlug, itemId) {
      const repo = git(projectAbsPath);
      const relFolder = path.join('scenes', sceneSlug, 'src', 'items', itemId);
      const absFolder = path.join(projectAbsPath, relFolder);
      if (!(await fs.stat(absFolder).catch(() => undefined))) return; // nothing to roll back
      try {
        // Restore the last committed state of this item only (the item may
        // have been generated successfully before), then drop whatever the
        // failed attempt left behind — never touching sibling items.
        await repo.checkout(['HEAD', '--', relFolder]);
        await repo.clean('f', ['-d', relFolder]);
      } catch (error) {
        logger.warn({ error, relFolder }, 'scoped item restore failed; deleting the folder');
        // No committed state to restore to: the folder is pure failed-attempt
        // output, so removing it is exactly the rollback.
        await fs.rm(absFolder, { recursive: true, force: true }).catch(() => undefined);
      }
    },

    async ensureSceneSources(projectAbsPath, scene) {
      const root = sceneRoot(projectAbsPath, scene.slug);
      const srcExists = async (): Promise<boolean> =>
        (await fs.stat(path.join(root, 'src')).catch(() => undefined)) !== undefined;
      if (await srcExists()) return 'intact';

      // The scene row exists but its folder is gone (deleted, partial
      // restore, crashed scaffold). The project repo is the source of
      // truth: committed sources — including generated item components —
      // come back with one checkout.
      try {
        await git(projectAbsPath).checkout(['HEAD', '--', path.join('scenes', scene.slug)]);
      } catch (error) {
        logger.warn({ error, slug: scene.slug }, 'scene restore from git failed; scaffolding');
      }
      if (await srcExists()) return 'restored';

      // Nothing committed (fresh scene, or git unavailable): rebuild the
      // scaffold. The timeline compiler regenerates the app-owned files
      // right after; item components need regeneration.
      await this.scaffoldScene(projectAbsPath, scene);
      return 'restored';
    },
  };
};

const assertWritableItemPath = (relativePath: string, allowDirectory = false): void => {
  if (path.isAbsolute(relativePath)) {
    throw new ForbiddenError('The path must be relative to the item folder.');
  }
  const normalized = path.normalize(relativePath);
  if (normalized === '.' || normalized.startsWith('..')) {
    throw new ForbiddenError('The path escapes the item folder.');
  }
  const ext = path.extname(normalized);
  if (!allowDirectory && ext !== '' && !ITEM_WRITABLE_EXTENSIONS.includes(ext)) {
    throw new ForbiddenError('Only .ts, .tsx, .json and .css files can be written.');
  }
};

const ensureWithin = (rootReal: string, candidate: string): void => {
  const rel = path.relative(rootReal, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ForbiddenError('The path escapes the scene folder.');
  }
};

const rootTsx = (scene: SceneEntity): string =>
  [
    '// AUTO-GENERATED by the studio. The composition metadata follows the database.',
    "import React from 'react';",
    "import { Composition } from 'remotion';",
    "import { Timeline } from './timeline.generated';",
    '',
    `export const SCENE_ID = '${scene.id}';`,
    '',
    'export const RemotionRoot: React.FC = () => (',
    '  <Composition',
    '    id={SCENE_ID}',
    '    component={Timeline}',
    `    durationInFrames={${scene.durationInFrames}}`,
    `    fps={${scene.fps}}`,
    `    width={${scene.width}}`,
    `    height={${scene.height}}`,
    '  />',
    ');',
    '',
  ].join('\n');

const emptyTimeline = (): string =>
  [
    '// AUTO-GENERATED by the studio. Do not edit; the agent cannot edit this file.',
    "import React from 'react';",
    "import { AbsoluteFill } from 'remotion';",
    '',
    'export const Timeline: React.FC = () => (',
    "  <AbsoluteFill style={{ backgroundColor: '#0b0b12' }} />",
    ');',
    '',
  ].join('\n');
