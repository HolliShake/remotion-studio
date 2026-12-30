import type { AssetEntity, AssetKind } from '../domain/asset';
export type { AssetKind };
import type { Actor } from '@/shared/types';

export interface CreateAssetInput {
  id: string;
  projectId: string;
  kind: AssetKind;
  origin: 'upload' | 'generated';
  relativePath: string;
  mimeType: string;
  durationMs: number | null;
  /** Decoded audio peaks (0..1, ~25/s) for waveform display. */
  waveform: number[] | null;
}

export interface AssetRepository {
  create(input: CreateAssetInput): Promise<AssetEntity>;
  findByIdForUser(actor: Actor, assetId: string): Promise<AssetEntity | undefined>;
  listByProjectForUser(actor: Actor, projectId: string): Promise<AssetEntity[]>;
  /** Unscoped by actor: used by the compiler and by item lookups that already verified the project. */
  findById(assetId: string): Promise<AssetEntity | undefined>;
  findByIds(assetIds: string[]): Promise<AssetEntity[]>;
  delete(assetId: string): Promise<void>;
  /** Items that mention or use this asset; blocks deletion. */
  usages(assetId: string): Promise<{ itemId: string; sceneTitle: string }[]>;
}

export interface AssetStore {
  /** Copies validated bytes into `assets/<assetId>.<ext>` and returns the relative path. */
  save(
    projectAbsPath: string,
    assetId: string,
    bytes: Uint8Array,
    extension: string,
  ): Promise<string>;
  delete(projectAbsPath: string, relativePath: string): Promise<void>;
  absPath(projectAbsPath: string, relativePath: string): string;
}

/** Decodes audio bytes into waveform peaks (0..1, ~25/s). */
export interface WaveformComputer {
  compute(bytes: Uint8Array): Promise<number[] | null>;
}

/** Inspects actual file content (magic bytes), probes audio duration and
 *  decodes audio into waveform peaks for the timeline display. */
export interface AssetInspector {
  inspect(bytes: Uint8Array): Promise<{
    mimeType: string;
    durationMs: number | null;
    /** Decoded audio peaks (0..1, ~25/s), when the file is decodable audio. */
    waveform: number[] | null;
  }>;
}

export type AudioGenerationRequest = {
  text: string;
  sceneTitle: string;
  itemPrompt: string;
};

/**
 * Copilot writes code, not sound: this port calls a speech, music or
 * sound-effect provider and saves the result as a generated asset.
 */
export interface AudioGenerator {
  readonly name: string;
  readonly configured: boolean;
  generate(
    request: AudioGenerationRequest,
    signal: AbortSignal,
  ): Promise<{
    bytes: Uint8Array;
    mimeType: string;
    durationMs: number;
  }>;
}

export interface AudioGenerationCapability {
  available: boolean;
  provider: string;
}
