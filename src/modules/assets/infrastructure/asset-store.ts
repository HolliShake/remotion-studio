import fs from 'node:fs/promises';
import path from 'node:path';
import type { AssetInspector, AssetStore } from '../application/ports';
import { fileTypeFromBuffer, type FileTypeResult } from 'file-type';
import { parseBuffer } from 'music-metadata';

const ASSETS_DIR = 'assets';

export const createAssetStore = (): AssetStore => ({
  async save(projectAbsPath, assetId, bytes, extension) {
    const assetsRoot = path.join(projectAbsPath, ASSETS_DIR);
    await fs.mkdir(assetsRoot, { recursive: true });
    const relativePath = path.posix.join(ASSETS_DIR, `${assetId}.${extension}`);
    await fs.writeFile(path.join(projectAbsPath, relativePath), bytes);
    return relativePath;
  },

  async delete(projectAbsPath, relativePath) {
    if (!relativePath.startsWith(`${ASSETS_DIR}/`)) {
      throw new Error('The asset path is invalid.');
    }
    await fs.rm(path.join(projectAbsPath, relativePath), { force: true });
  },

  absPath(projectAbsPath, relativePath) {
    if (!relativePath.startsWith(`${ASSETS_DIR}/`) || relativePath.includes('..')) {
      throw new Error('The asset path is invalid.');
    }
    return path.join(projectAbsPath, relativePath);
  },
});

/** Peaks per second of decoded audio; ~25 keeps a 3-minute clip under 5k values. */
export const WAVEFORM_PEAKS_PER_SECOND = 25;

const computeWaveformPeaks = async (bytes: Uint8Array): Promise<number[] | null> => {
  try {
    // Loaded at runtime: audio-decode lazily maps formats to decoders and
    // Turbopack's static analysis chokes on optional ones that are absent.
    const { default: decode } = await import(/* turbopackIgnore: true */ 'audio-decode');
    const audioBuffer = await decode(bytes);
    const length = audioBuffer.channelData[0]?.length ?? 0;
    const sampleRate = audioBuffer.sampleRate;
    if (length === 0 || !sampleRate) return null;
    const channels = Math.min(audioBuffer.channelData.length, 2);
    const samplesPerPeak = Math.max(1, Math.floor(sampleRate / WAVEFORM_PEAKS_PER_SECOND));
    const peakCount = Math.ceil(length / samplesPerPeak);
    const peaks: number[] = [];
    for (let peak = 0; peak < peakCount; peak += 1) {
      const from = peak * samplesPerPeak;
      const to = Math.min(from + samplesPerPeak, length);
      let max = 0;
      for (let ch = 0; ch < channels; ch += 1) {
        const data = audioBuffer.channelData[ch]!;
        for (let i = from; i < to; i += 1) {
          const value = Math.abs(data[i]!);
          if (value > max) max = value;
        }
      }
      peaks.push(Math.round(Math.min(1, max) * 1000) / 1000);
    }
    return peaks;
  } catch {
    // Undecodable audio still uploads; the item shows no waveform.
    return null;
  }
};

/** Port implementation for generated audio (e.g. the TTS job). */
export const createWaveformComputer = (): {
  compute(bytes: Uint8Array): Promise<number[] | null>;
} => ({
  compute: (bytes) => computeWaveformPeaks(bytes),
});

/** Checks the actual file content (magic bytes), never the declared mime type. */
export const createAssetInspector = (): AssetInspector => ({
  async inspect(bytes) {
    const type: FileTypeResult | undefined = await fileTypeFromBuffer(bytes);
    const mimeType = type?.mime ?? 'application/octet-stream';
    let durationMs: number | null = null;
    let waveform: number[] | null = null;
    if (mimeType.startsWith('audio/')) {
      try {
        const metadata = await parseBuffer(bytes);
        const duration = metadata.format.duration;
        if (duration && Number.isFinite(duration)) {
          durationMs = Math.round(duration * 1000);
        }
      } catch {
        durationMs = null;
      }
      waveform = await computeWaveformPeaks(bytes);
    }
    return { mimeType, durationMs, waveform };
  },
});
