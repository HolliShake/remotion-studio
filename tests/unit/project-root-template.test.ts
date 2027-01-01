import { describe, expect, it } from 'vitest';
import {
  projectIndexTs,
  projectRootTsx,
  type RootCompositionScene,
} from '@/modules/timeline/domain/root-templates';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { SceneEntity } from '@/modules/scenes/domain/scene';
import { createTestFileWorkspace } from '../helpers/remotion-skills';

/**
 * The project workspace is one Remotion project whose Root holds every
 * scene as a composition view — one template serves the live workspace and
 * the standalone export.
 */

const scene = (id: string, slug: string): RootCompositionScene => ({
  id,
  slug,
  durationInFrames: 120,
  fps: 30,
  width: 1920,
  height: 1080,
});

describe('project root template', () => {
  it('registers every scene as a composition view', () => {
    const root = projectRootTsx([scene('id-1', 'cold-open'), scene('id-2', 'outro')], '../scenes/');
    expect(root).toContain(
      "import { Timeline as Scene0 } from '../scenes/cold-open/src/timeline.generated'",
    );
    expect(root).toContain("id='id-1'");
    expect(root).toContain("id='id-2'");
    expect(root).toContain('durationInFrames={120}');
    expect(root).toContain('fps={30}');
    expect(root).toContain('width={1920}');
    expect(root).toContain('height={1080}');
  });

  it('emits a loadable root for a project without scenes', () => {
    const root = projectRootTsx([], '../scenes/');
    expect(root).toContain('RemotionRoot');
    expect(root).toContain('scenes register here');
  });

  it('registers an extra combined composition when given one', () => {
    const root = projectRootTsx([scene('id-1', 'intro')], './scenes/', {
      importName: 'ExportTimeline',
      importPath: './ProjectExport',
      id: 'project-export',
      durationInFrames: 240,
      fps: 30,
      width: 1920,
      height: 1080,
    });
    expect(root).toContain("import { ExportTimeline } from './ProjectExport'");
    expect(root).toContain("id='project-export'");
    expect(root).toContain('durationInFrames={240}');
  });

  it('entry point registers the root', () => {
    expect(projectIndexTs()).toContain('registerRoot(RemotionRoot)');
  });
});

describe('workspace scaffolds Remotion scenes', () => {
  const workspace = createTestFileWorkspace();

  it('scaffolds the project workspace and its shared runtime dependencies', async () => {
    const { projectAbsPath } = await workspace.scaffoldProject('user-root', 'project-root-1');
    const pkg = JSON.parse(await fs.readFile(path.join(projectAbsPath, 'package.json'), 'utf8'));
    expect(pkg.dependencies).toMatchObject({
      react: expect.any(String),
      'react-dom': expect.any(String),
      remotion: expect.any(String),
      '@remotion/player': expect.any(String),
    });
    expect(await fs.readFile(path.join(projectAbsPath, 'pnpm-workspace.yaml'), 'utf8')).toContain(
      'scenes/*',
    );
    expect(await fs.readFile(path.join(projectAbsPath, '.gitignore'), 'utf8')).toContain(
      'node_modules',
    );
    await fs.rm(projectAbsPath, { recursive: true, force: true });
  });

  it('scaffolds a scene with a loadable root and empty timeline', async () => {
    const { projectAbsPath } = await workspace.scaffoldProject('user-root', 'project-root-2');
    const entity = {
      id: 'scene-a',
      projectId: 'p',
      title: 'A',
      description: null,
      slug: 'scene-a',
      position: 0,
      fps: 30,
      width: 1920,
      height: 1080,
      durationInFrames: 90,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as SceneEntity;
    await workspace.scaffoldScene(projectAbsPath, entity);

    const root = await fs.readFile(
      path.join(projectAbsPath, 'scenes', entity.slug, 'src', 'Root.tsx'),
      'utf8',
    );
    const timeline = await fs.readFile(
      path.join(projectAbsPath, 'scenes', entity.slug, 'src', 'timeline.generated.tsx'),
      'utf8',
    );
    expect(root).toContain(`const SCENE_ID = '${entity.id}'`);
    expect(root).toContain('durationInFrames={90}');
    expect(timeline).toContain('export const Timeline');
    await fs.rm(projectAbsPath, { recursive: true, force: true });
  });
});
