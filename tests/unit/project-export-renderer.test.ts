import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rendererMocks = vi.hoisted(() => ({
  bundle: vi.fn(async () => 'file:///project-export'),
  selectComposition: vi.fn(async () => ({ id: 'project-export' })),
  renderMedia: vi.fn(async (input: { outputLocation: string }) => input.outputLocation),
}));

vi.mock('@remotion/bundler', () => ({ bundle: rendererMocks.bundle }));
vi.mock('@remotion/renderer', () => ({
  selectComposition: rendererMocks.selectComposition,
  renderMedia: rendererMocks.renderMedia,
}));

import { createVideoRenderer } from '@/modules/agent/infrastructure/remotion-renderers';

let projectAbsPath = '';

beforeEach(async () => {
  projectAbsPath = await fs.mkdtemp(path.join(os.tmpdir(), 'project-export-'));
  vi.clearAllMocks();
});

afterEach(async () => {
  await fs.rm(projectAbsPath, { recursive: true, force: true });
});

describe('project export resolution', () => {
  it.each([
    { width: 2560, height: 1440 },
    { width: 1440, height: 2560 },
  ])('uses the requested $width×$height output size', async (outputSize) => {
    await createVideoRenderer().renderProject({
      projectAbsPath,
      scenes: [
        {
          sceneId: 'scene-1',
          projectId: 'project-1',
          projectAbsPath,
          slug: 'scene-1',
          fps: 30,
          width: 1920,
          height: 1080,
          durationInFrames: 90,
        },
      ],
      outputSize,
      onProgress: () => undefined,
    });

    const source = await fs.readFile(
      path.join(projectAbsPath, '.export', 'src', 'index.tsx'),
      'utf8',
    );
    expect(source).toContain(`width={${outputSize.width}} height={${outputSize.height}}`);
    expect(rendererMocks.renderMedia.mock.calls[0]?.[0].outputLocation).toContain(
      `${outputSize.width}x${outputSize.height}`,
    );
  });
});
