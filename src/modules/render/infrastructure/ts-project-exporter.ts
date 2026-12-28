import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { BadRequestError } from '@/shared/errors';

/**
 * Standalone TypeScript project export: zips a self-contained Remotion
 * project (package.json, tsconfig, src/Root.tsx, every scene's generated
 * sources and the public assets) that runs with `npm i && npx remotion studio`
 * without any studio around it.
 */

export interface ExportSceneInput {
  sceneId: string;
  slug: string;
  title: string;
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
}

// ── Minimal ZIP writer (stored, no dependencies) ───────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

const crc32 = (data: Buffer): number => {
  let crc = 0xffffffff;
  for (const byte of data) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

/** DOS date/time from a Date, for the zip headers. */
const dosTime = (date: Date): { time: number; date: number } => ({
  time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
  date: ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
});

interface ZipEntry {
  name: string;
  data: Buffer;
}

/** Builds a stored (uncompressed) zip archive from file entries. */
const buildZip = (entries: ZipEntry[]): Buffer => {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const { time, date } = dosTime(new Date());

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local file header
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // method: stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18); // compressed
    local.writeUInt32LE(entry.data.length, 22); // uncompressed
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    chunks.push(local, nameBuf, entry.data);

    const centralEntry = Buffer.alloc(46);
    centralEntry.writeUInt32LE(0x02014b50, 0); // central directory header
    centralEntry.writeUInt16LE(20, 4); // version made by
    centralEntry.writeUInt16LE(20, 6); // version needed
    centralEntry.writeUInt16LE(0x0800, 8);
    centralEntry.writeUInt16LE(0, 10);
    centralEntry.writeUInt16LE(time, 12);
    centralEntry.writeUInt16LE(date, 14);
    centralEntry.writeUInt32LE(crc, 16);
    centralEntry.writeUInt32LE(entry.data.length, 20);
    centralEntry.writeUInt32LE(entry.data.length, 24);
    centralEntry.writeUInt16LE(nameBuf.length, 28);
    centralEntry.writeUInt16LE(0, 30); // extra
    centralEntry.writeUInt16LE(0, 32); // comment
    centralEntry.writeUInt16LE(0, 34); // disk number
    centralEntry.writeUInt16LE(0, 36); // internal attrs
    centralEntry.writeUInt32LE(0, 38); // external attrs
    centralEntry.writeUInt32LE(offset, 42);
    central.push(centralEntry, nameBuf);

    offset += 30 + nameBuf.length + entry.data.length;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); // end of central directory
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
};

// ── Project files ──────────────────────────────────────────────────────────────

/** Recursively collects files of a directory as zip entries. */
const collectDir = async (absDir: string, prefix: string): Promise<ZipEntry[]> => {
  const entries: ZipEntry[] = [];
  let dirents;
  try {
    dirents = await fs.readdir(absDir, { withFileTypes: true });
  } catch {
    return entries; // missing dir (e.g. no assets) is fine
  }
  for (const dirent of dirents) {
    if (dirent.name === '.stills' || dirent.name === 'renders' || dirent.name === '.git') continue;
    const abs = path.join(absDir, dirent.name);
    const name = `${prefix}${dirent.name}`;
    if (dirent.isDirectory()) {
      entries.push(...(await collectDir(abs, `${name}/`)));
    } else if (dirent.isFile()) {
      entries.push({ name, data: await fs.readFile(abs) });
    }
  }
  return entries;
};

const compositionId = (scene: ExportSceneInput): string => scene.slug || scene.sceneId;

const rootTsx = (scenes: ExportSceneInput[]): string => {
  const imports = scenes
    .map(
      (scene, index) =>
        `import { Timeline as Scene${index} } from './scenes/${scene.slug}/src/timeline.generated';`,
    )
    .join('\n');
  const compositions = scenes
    .map(
      (scene, index) =>
        `  <Composition\n    id='${compositionId(scene)}'\n    component={Scene${index}}\n    durationInFrames={${scene.durationInFrames}}\n    fps={${scene.fps}}\n    width={${scene.width}}\n    height={${scene.height}}\n  />`,
    )
    .join('\n');
  const first = scenes[0]!;
  const totalDuration = scenes.reduce((sum, scene) => sum + scene.durationInFrames, 0);
  return [
    '// AUTO-GENERATED project export. One composition per scene, plus the',
    '// combined project-export timeline that plays them in order.',
    "import React from 'react';",
    "import { AbsoluteFill, Composition, registerRoot } from 'remotion';",
    "import { ExportTimeline } from './ProjectExport';",
    imports,
    '',
    'const RemotionRoot: React.FC = () => (',
    '  <AbsoluteFill>',
    compositions,
    `  <Composition id='project-export' component={ExportTimeline} durationInFrames={${totalDuration}} fps={${first.fps}} width={${first.width}} height={${first.height}} />`,
    '  </AbsoluteFill>',
    ');',
    'registerRoot(RemotionRoot);',
    '',
  ].join('\n');
};

const remotionVersion = (): string => {
  try {
    // Resolved from the studio's own dependency so the export always matches
    // the Remotion version the code was generated against.
    const pkgJson = require.resolve('remotion/package.json');
    return JSON.parse(fsSync.readFileSync(pkgJson, 'utf8')).version as string;
  } catch {
    return '4.0.551';
  }
};

export interface TypeScriptProjectExport {
  fileName: string;
  buffer: Buffer;
}

/**
 * Assembles the standalone project zip. `compileScene` lets the caller
 * re-compile each scene's generated sources from the database first so the
 * export always reflects the current timeline, not a stale bundle.
 */
export const buildTypeScriptProjectZip = async (input: {
  projectAbsPath: string;
  projectName: string;
  scenes: ExportSceneInput[];
  compileScene: (sceneId: string) => Promise<void>;
}): Promise<TypeScriptProjectExport> => {
  const { projectAbsPath, scenes } = input;
  if (scenes.length === 0) {
    throw new BadRequestError('The project has no scenes to export.');
  }
  for (const scene of scenes) {
    await input.compileScene(scene.sceneId);
  }

  const version = remotionVersion();
  const rootDir = 'remotion-project';
  const entries: ZipEntry[] = [];

  const safeName =
    input.projectName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'studio-export';

  entries.push({
    name: `${rootDir}/package.json`,
    data: Buffer.from(
      `${JSON.stringify(
        {
          name: safeName,
          private: true,
          scripts: {
            start: 'remotion studio',
            render: 'remotion render',
            upgrade: 'remotion upgrade',
          },
          dependencies: {
            react: '19.3.1',
            'react-dom': '19.3.1',
            remotion: version,
            '@remotion/cli': version,
            '@remotion/player': version,
            '@remotion/transitions': version,
            '@remotion/motion-blur': version,
            '@remotion/noise': version,
            '@remotion/shapes': version,
            '@remotion/paths': version,
            // 3D items: three.js via @react-three/fiber or @remotion/three.
            three: '^0.188.0',
            '@react-three/fiber': '^9.0.0',
            '@remotion/three': version,
          },
          devDependencies: {
            '@types/react': '^19',
            // three itself ships no declaration files; the export needs these
            // for `tsc` when items use 3D.
            '@types/three': '^0.188.0',
            typescript: '^5',
          },
        },
        null,
        2,
      )}\n`,
      'utf8',
    ),
  });

  entries.push({
    name: `${rootDir}/tsconfig.json`,
    data: Buffer.from(
      `${JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            lib: ['DOM', 'DOM.Iterable', 'ES2022'],
            module: 'ESNext',
            moduleResolution: 'Bundler',
            jsx: 'react-jsx',
            strict: true,
            noEmit: true,
            skipLibCheck: true,
            esModuleInterop: true,
            resolveJsonModule: true,
            isolatedModules: true,
          },
          include: ['src'],
        },
        null,
        2,
      )}\n`,
      'utf8',
    ),
  });

  entries.push({
    name: `${rootDir}/remotion.config.ts`,
    data: Buffer.from(
      [
        "import { Config } from '@remotion/cli/config';",
        '',
        "Config.setVideoImageFormat('jpeg');",
        'Config.setOverwriteOutput(true);',
        '',
      ].join('\n'),
      'utf8',
    ),
  });

  const fpsSet = new Set(scenes.map((scene) => scene.fps));
  const mixedFps = fpsSet.size > 1;
  const sequences = scenes
    .map((scene, index) => {
      const startFrame = scenes.slice(0, index).reduce((sum, s) => sum + s.durationInFrames, 0);
      return `      <Sequence from={${startFrame}} durationInFrames={${scene.durationInFrames}}>`;
    })
    .map((open, index) => `${open}\n        <Scene${index} />\n      </Sequence>`)
    .join('\n');
  const combinedTsx = [
    '// AUTO-GENERATED: plays every scene of the project in order. Imported by',
    '// Root.tsx as the project-export composition.',
    "import React from 'react';",
    "import { AbsoluteFill, Sequence } from 'remotion';",
    scenes
      .map(
        (scene, index) =>
          `import { Timeline as Scene${index} } from './scenes/${scene.slug}/src/timeline.generated';`,
      )
      .join('\n'),
    '',
    'export const ExportTimeline: React.FC = () => (',
    "  <AbsoluteFill style={{ backgroundColor: '#0b0b12' }}>",
    sequences,
    '  </AbsoluteFill>',
    ');',
    '',
  ].join('\n');

  entries.push({
    name: `${rootDir}/src/index.ts`,
    data: Buffer.from(
      [
        "import { registerRoot } from 'remotion';",
        "import { RemotionRoot } from './Root';",
        'registerRoot(RemotionRoot);',
        '',
      ].join('\n'),
      'utf8',
    ),
  });
  entries.push({ name: `${rootDir}/src/Root.tsx`, data: Buffer.from(rootTsx(scenes), 'utf8') });
  entries.push({
    name: `${rootDir}/src/ProjectExport.tsx`,
    data: Buffer.from(combinedTsx, 'utf8'),
  });

  entries.push({
    name: `${rootDir}/README.md`,
    data: Buffer.from(
      [
        `# ${input.projectName} (Remotion export)`,
        '',
        'A standalone Remotion project exported from AI Remotion Studio. Nothing from the',
        'studio is required — install and run:',
        '',
        '```bash',
        'npm install',
        'npx remotion studio   # opens Remotion Studio on http://localhost:3000',
        '```',
        '',
        '## Compositions',
        '',
        ...scenes.map(
          (scene) =>
            `- \`${compositionId(scene)}\` — ${scene.title} (${scene.width}x${scene.height} @ ${scene.fps}fps, ${scene.durationInFrames} frames)`,
        ),
        '- `project-export` — every scene in order (see `src/ProjectExport.tsx`)',
        '',
        mixedFps
          ? "> Note: the scenes use different frame rates, so the combined `project-export`\n> composition plays at the first scene's fps. Render the per-scene compositions\n> for exact timing."
          : '> All scenes share the same frame rate, so `project-export` is frame-exact.',
        '',
        '## Render a video',
        '',
        '```bash',
        `npx remotion render ${compositionId(scenes[0]!)} out/${safeName}-${scenes[0]!.slug}.mp4`,
        '```',
        '',
        'Scene sources live in `src/scenes/<slug>/src` (timeline.generated.tsx + items),',
        'assets referenced by them in `public/assets`.',
        '',
      ].join('\n'),
      'utf8',
    ),
  });

  // Scene sources: src/scenes/<slug>/… (as generated on disk).
  for (const scene of scenes) {
    const sceneSrcDir = path.join(projectAbsPath, 'scenes', scene.slug, 'src');
    entries.push(...(await collectDir(sceneSrcDir, `${rootDir}/src/scenes/${scene.slug}/src/`)));
  }
  // Assets: the generated code uses staticFile('assets/…'), which maps to the
  // public dir — copy the project's assets folder into public/assets.
  entries.push(
    ...(await collectDir(path.join(projectAbsPath, 'assets'), `${rootDir}/public/assets/`)),
  );

  // Sanity check: every scene must actually have a generated timeline.
  const hasTimeline = (name: string) => entries.some((entry) => entry.name === name);
  for (const scene of scenes) {
    if (!hasTimeline(`${rootDir}/src/scenes/${scene.slug}/src/timeline.generated.tsx`)) {
      throw new BadRequestError(
        `Scene "${scene.title}" has no generated sources yet. Open it in the studio once (or rebuild its preview) and export again.`,
      );
    }
  }

  return {
    fileName: `${safeName}-remotion-project.zip`,
    buffer: buildZip(entries),
  };
};

/** Converts a Buffer into a fetch Response body stream. */
export const bufferToStream = (buffer: Buffer): ReadableStream => {
  const passthrough = new PassThrough();
  passthrough.end(buffer);
  return Readable.toWeb(passthrough) as unknown as ReadableStream;
};
