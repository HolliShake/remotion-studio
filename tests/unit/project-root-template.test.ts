import { describe, expect, it } from 'vitest';
import {
  projectIndexTs,
  projectRootTsx,
  type RootCompositionScene,
} from '@/modules/timeline/domain/root-templates';
import { AGENT_SYSTEM_PROMPT, buildAgentSystemPrompt } from '@/modules/agent/domain/agent';
import { createTestFileWorkspace } from '../helpers/remotion-skills';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { SceneEntity } from '@/modules/scenes/domain/scene';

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

describe('workspace scaffolds one Remotion project', () => {
  const workspace = createTestFileWorkspace();

  it('scaffolds a project that is itself a Remotion (+ three.js) project', async () => {
    const { projectAbsPath } = await workspace.scaffoldProject('user-root', 'project-root-1');
    const pkg = JSON.parse(await fs.readFile(path.join(projectAbsPath, 'package.json'), 'utf8'));
    expect(pkg.dependencies.remotion).toBeDefined();
    expect(pkg.dependencies['@remotion/three']).toBeDefined();
    expect(pkg.dependencies.three).toBeDefined();
    expect(pkg.dependencies['@remotion/transitions']).toBeDefined();
    expect(await fs.readFile(path.join(projectAbsPath, 'remotion.config.ts'), 'utf8')).toContain(
      'setPublicDir',
    );
    expect(await fs.readFile(path.join(projectAbsPath, 'src', 'index.ts'), 'utf8')).toContain(
      'registerRoot',
    );
    const skill = await fs.readFile(
      path.join(projectAbsPath, '.agents', 'skills', 'remotion-markup', 'SKILL.md'),
      'utf8',
    );
    expect(skill).toContain('name: remotion-markup');
    expect(skill).toContain('version: test');
    expect(buildAgentSystemPrompt(skill)).toContain(skill);
    const audioAwarePrompt = buildAgentSystemPrompt(skill, {
      available: true,
      provider: 'qvac-chatterbox-turbo (local)',
    });
    expect(audioAwarePrompt).toContain('Provider: qvac-chatterbox-turbo (local)');
    expect(audioAwarePrompt).toContain('Available: yes');
    expect(AGENT_SYSTEM_PROMPT).toContain('MUST apply the official `remotion-markup` skill');
    expect(
      await workspace.readRemotionSkillFile(projectAbsPath, 'remotion-markup/sequencing.md'),
    ).toContain('Test sequencing reference');
    await expect(
      workspace.readRemotionSkillFile(projectAbsPath, '../../package.json'),
    ).rejects.toThrow();
    // Zero scenes: still a valid, loadable root.
    expect(await fs.readFile(path.join(projectAbsPath, 'src', 'Root.tsx'), 'utf8')).toContain(
      'RemotionRoot',
    );
    await fs.rm(projectAbsPath, { recursive: true, force: true });
  });

  it('registers scaffolded scenes in the project root and skips missing ones', async () => {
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

    // Scaffolded scenes have a timeline on disk → registered as views.
    await workspace.writeProjectRoot(projectAbsPath, [
      {
        id: entity.id,
        slug: entity.slug,
        durationInFrames: entity.durationInFrames,
        fps: entity.fps,
        width: entity.width,
        height: entity.height,
      },
      // A scene whose folder was never scaffolded → must be skipped.
      {
        id: 'scene-b',
        slug: 'scene-b',
        durationInFrames: 60,
        fps: 30,
        width: 1920,
        height: 1080,
      },
    ]);
    const root = await fs.readFile(path.join(projectAbsPath, 'src', 'Root.tsx'), 'utf8');
    expect(root).toContain("id='scene-a'");
    expect(root).not.toContain("id='scene-b'");
    expect(root).not.toContain('scene-b/src');
    await fs.rm(projectAbsPath, { recursive: true, force: true });
  });
});
