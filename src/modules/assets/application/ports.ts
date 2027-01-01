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
  /** Per-request voice and speed; the provider's defaults apply when omitted. */
  voice?: string | undefined;
  speed?: number | undefined;
  language?: string | undefined;
  /** A preset may switch the local engine/model or the hosted model. */
  engine?: string | undefined;
  model?: string | undefined;
};

export type GeneratedAudio = {
  bytes: Uint8Array;
  mimeType: string;
  /** Audio length, when the provider reports it; probed from the file otherwise. */
  durationMs: number | null;
};

/** What a speech provider is and how it is currently set up. */
export type AudioGeneratorInfo = {
  readonly provider: 'openai' | 'qvac';
  readonly model: string;
  readonly engine?: string | undefined;
  readonly language?: string | undefined;
  readonly voice?: string | undefined;
};

/**
 * Copilot writes code, not sound: this port calls a speech, music or
 * sound-effect provider and saves the result as a generated asset.
 */
export interface AudioGenerator {
  readonly name: string;
  readonly configured: boolean;
  /** Why the provider is (not) configured, shown in the UI and MCP. */
  readonly detail: string;
  readonly info: AudioGeneratorInfo;
  generate(request: AudioGenerationRequest, signal: AbortSignal): Promise<GeneratedAudio>;
}
