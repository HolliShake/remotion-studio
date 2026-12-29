import { describe, expect, it } from 'vitest';
import { buildTypeScriptProjectZip } from '@/modules/render/infrastructure/ts-project-exporter';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Minimal ZIP central-directory reader: pulls the file names back out so the
 * export can be asserted without a third-party unzip dependency.
 */
const listZipEntries = (buffer: Buffer): string[] => {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('no EOCD');
  const count = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const names: string[] = [];
  let pos = centralOffset;
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(pos) !== 0x02014b50) throw new Error('bad central header');
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    names.push(buffer.toString('utf8', pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return names;
};

const extractEntry = (buffer: Buffer, name: string): string => {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  let pos = centralOffset;
  for (let i = 0; i < count; i++) {
    const nameLen = buffer.readUInt16LE(pos + 28);
    const entryName = buffer.toString('utf8', pos + 46, pos + 46 + nameLen);
    if (entryName === name) {
      const localOffset = buffer.readUInt32LE(pos + 42);
      const localNameLen = buffer.readUInt16LE(localOffset + 26);
      const localExtraLen = buffer.readUInt16LE(localOffset + 28);
      const size = buffer.readUInt32LE(localOffset + 18);
      const start = localOffset + 30 + localNameLen + localExtraLen;
      return buffer.toString('utf8', start, start + size);
    }
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    pos += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`entry ${name} not found`);
};

describe('TypeScript project export', () => {
  const buildFixture = async () => {
    const projectAbsPath = await fs.mkdtemp(path.join(os.tmpdir(), 'ts-export-'));
    const sceneSrc = path.join(projectAbsPath, 'scenes', 'intro', 'src');
    await fs.mkdir(path.join(sceneSrc, 'items'), { recursive: true });
    await fs.writeFile(
      path.join(sceneSrc, 'timeline.generated.tsx'),
      '// AUTO-GENERATED\nexport const Timeline: React.FC = () => null;',
    );
    await fs.mkdir(path.join(sceneSrc, 'items', 'item-1'), { recursive: true });
    await fs.writeFile(path.join(sceneSrc, 'items', 'item-1', 'index.tsx'), 'export {}');
    await fs.mkdir(path.join(projectAbsPath, 'assets'), { recursive: true });
    await fs.writeFile(path.join(projectAbsPath, 'assets', 'voice.mp3'), 'fake-mp3-bytes');
    return projectAbsPath;
  };

  it('zips a runnable standalone project with Root, per-scene sources and assets', async () => {
    const projectAbsPath = await buildFixture();
    const compiled: string[] = [];
    const result = await buildTypeScriptProjectZip({
      projectAbsPath,
      projectName: 'My Launch Video',
      scenes: [
        {
          sceneId: 'scene-1',
          slug: 'intro',
          title: 'Intro',
          fps: 60,
          width: 1920,
          height: 1080,
          durationInFrames: 120,
        },
      ],
      compileScene: async (sceneId) => {
        compiled.push(sceneId);
      },
    });

    expect(result.fileName).toBe('my-launch-video-remotion-project.zip');
    expect(compiled).toEqual(['scene-1']); // recompiled before export

    const names = listZipEntries(result.buffer);
    expect(names).toContain('remotion-project/package.json');
    expect(names).toContain('remotion-project/tsconfig.json');
    expect(names).toContain('remotion-project/remotion.config.ts');
    expect(names).toContain('remotion-project/src/index.ts');
    expect(names).toContain('remotion-project/src/Root.tsx');
    expect(names).toContain('remotion-project/src/ProjectExport.tsx');
    expect(names).toContain('remotion-project/src/scenes/intro/src/timeline.generated.tsx');
    expect(names).toContain('remotion-project/src/scenes/intro/src/items/item-1/index.tsx');
    expect(names).toContain('remotion-project/public/assets/voice.mp3');

    const root = extractEntry(result.buffer, 'remotion-project/src/Root.tsx');
    expect(root).toContain("id='intro'");
    expect(root).toContain('fps={60}');
    expect(root).toContain("id='project-export'");

    const entry = extractEntry(result.buffer, 'remotion-project/src/index.ts');
    expect(entry).toContain('registerRoot');

    const pkg = JSON.parse(extractEntry(result.buffer, 'remotion-project/package.json'));
    expect(pkg.dependencies.remotion).toMatch(/^[0-9]/);
    expect(pkg.dependencies['@remotion/cli']).toMatch(/^[0-9]/);

    await fs.rm(projectAbsPath, { recursive: true, force: true });
  });

  it('combines scenes in order in the project-export timeline', async () => {
    const projectAbsPath = await buildFixture();
    const secondSrc = path.join(projectAbsPath, 'scenes', 'outro', 'src');
    await fs.mkdir(path.join(secondSrc), { recursive: true });
    await fs.writeFile(
      path.join(secondSrc, 'timeline.generated.tsx'),
      'export const Timeline: React.FC = () => null;',
    );

    const result = await buildTypeScriptProjectZip({
      projectAbsPath,
      projectName: 'P',
      scenes: [
        {
          sceneId: 'a',
          slug: 'intro',
          title: 'Intro',
          fps: 30,
          width: 1920,
          height: 1080,
          durationInFrames: 90,
        },
        {
          sceneId: 'b',
          slug: 'outro',
          title: 'Outro',
          fps: 30,
          width: 1920,
          height: 1080,
          durationInFrames: 60,
        },
      ],
      compileScene: async () => undefined,
    });

    const combined = extractEntry(result.buffer, 'remotion-project/src/ProjectExport.tsx');
    expect(combined).toContain('<Sequence from={0} durationInFrames={90}>');
    expect(combined).toContain('<Sequence from={90} durationInFrames={60}>');
    expect(combined).not.toContain('registerRoot');

    await fs.rm(projectAbsPath, { recursive: true, force: true });
  });

  it('rejects a project whose scene has no generated sources', async () => {
    const projectAbsPath = await fs.mkdtemp(path.join(os.tmpdir(), 'ts-export-empty-'));
    await expect(
      buildTypeScriptProjectZip({
        projectAbsPath,
        projectName: 'P',
        scenes: [
          {
            sceneId: 'a',
            slug: 'nothing',
            title: 'Nothing',
            fps: 30,
            width: 1920,
            height: 1080,
            durationInFrames: 30,
          },
        ],
        compileScene: async () => undefined,
      }),
    ).rejects.toThrow(/no generated sources/i);
    await fs.rm(projectAbsPath, { recursive: true, force: true });
  });
});
