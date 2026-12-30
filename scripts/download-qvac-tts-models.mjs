#!/usr/bin/env node
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { QVACRegistryClient } = require('@qvac/registry-client');

const outputDir = path.resolve('data/tts-models/chatterbox');
const files = [
  {
    name: 'chatterbox-t3-turbo.gguf',
    registryPath: 'qvac_models_compiled/ggml/chatterbox/2026-05-18/chatterbox-t3-turbo-q4_0.gguf',
  },
  {
    name: 'chatterbox-s3gen.gguf',
    registryPath: 'qvac_models_compiled/ggml/chatterbox/2026-06-01/chatterbox-s3gen-q4_0.gguf',
  },
];

const formatBytes = (bytes) => {
  if (!Number.isFinite(bytes) || bytes < 0) return 'unknown';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
};

const showProgress = (fileName) => {
  let lastOutputAt = 0;
  let previousBytes = 0;
  let previousAt = Date.now();
  let displayed = false;

  return {
    update({ downloaded, total, cachedBlocks, totalBlocks }) {
      const now = Date.now();
      if (now - lastOutputAt < 1000 && (total <= 0 || downloaded < total)) return;
      const elapsedSeconds = Math.max((now - previousAt) / 1000, 0.001);
      const speed = Math.max(downloaded - previousBytes, 0) / elapsedSeconds;
      const percentage = total > 0 ? ` (${((downloaded / total) * 100).toFixed(1)}%)` : '';
      const detail = `${formatBytes(downloaded)} / ${formatBytes(total)}${percentage} · ${formatBytes(speed)}/s · ${cachedBlocks}/${totalBlocks} cached blocks`;

      if (process.stdout.isTTY) {
        const ratio = total > 0 ? Math.min(downloaded / total, 1) : 0;
        const width = 24;
        const bar = `${'='.repeat(Math.round(ratio * width))}${' '.repeat(width - Math.round(ratio * width))}`;
        process.stdout.write(`\r  ${fileName} [${bar}] ${detail}`);
      } else {
        console.log(`  ${fileName}: ${detail}`);
      }

      displayed = true;
      lastOutputAt = now;
      previousAt = now;
      previousBytes = downloaded;
    },
    finish() {
      if (displayed && process.stdout.isTTY) process.stdout.write('\n');
    },
  };
};

const download = async () => {
  mkdirSync(outputDir, { recursive: true });
  const client = new QVACRegistryClient();
  let failures = 0;

  try {
    console.log(`Downloading Chatterbox Turbo GGUFs to ${outputDir}`);
    console.log('Connecting to the QVAC model registry...');
    await client.ready();

    for (const [index, file] of files.entries()) {
      const destination = path.join(outputDir, file.name);
      if (existsSync(destination)) {
        const existing = statSync(destination);
        if (existing.isFile() && existing.size > 0) {
          console.log(`[${index + 1}/${files.length}] ${file.name} is already present; skipping.`);
          continue;
        }
      }

      const partialPath = `${destination}.part`;
      console.log(`[${index + 1}/${files.length}] Downloading ${file.name}`);
      console.log(`  Registry path: s3/${file.registryPath}`);
      const progress = showProgress(file.name);
      const startedAt = Date.now();
      try {
        await client.downloadModel(file.registryPath, 's3', {
          outputFile: partialPath,
          timeout: 600_000,
          onProgress: progress.update,
        });
        const downloaded = statSync(partialPath);
        if (!downloaded.isFile() || downloaded.size === 0) {
          throw new Error('The registry returned an empty model file.');
        }
        if (existsSync(destination)) unlinkSync(destination);
        renameSync(partialPath, destination);
        progress.finish();
        console.log(`  Finished ${file.name} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s.`);
      } catch (error) {
        progress.finish();
        console.error(`  Failed ${file.name}: ${error instanceof Error ? error.message : error}`);
        try {
          if (existsSync(partialPath)) unlinkSync(partialPath);
        } catch (cleanupError) {
          console.error(
            `  Could not remove incomplete download ${partialPath}: ${cleanupError instanceof Error ? cleanupError.message : cleanupError}`,
          );
        }
        failures++;
      }
    }
  } finally {
    try {
      await client.close();
    } catch (error) {
      console.error(
        `Could not close the QVAC registry client: ${error instanceof Error ? error.message : error}`,
      );
      failures++;
    }
  }

  if (failures > 0) {
    console.error(`${failures} model download(s) failed.`);
    process.exitCode = 1;
  } else {
    console.log('Chatterbox Turbo models are ready.');
  }
};

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(
    'Downloads the Chatterbox Turbo GGUF model files with live byte, percentage, speed, and registry-block progress.',
  );
  console.log('Usage: npm run tts:models:download');
} else {
  download().catch((error) => {
    console.error(`Model download failed: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  });
}
