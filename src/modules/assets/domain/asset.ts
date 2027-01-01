import { BadRequestError, NotFoundError } from '@/shared/errors';

/** Asset kinds; must stay in sync with the database enum. */
export type AssetKind = 'audio' | 'image' | 'video' | 'font';

export type AssetEntity = {
  id: string;
  projectId: string;
  kind: AssetKind;
  origin: 'upload' | 'generated';
  relativePath: string;
  mimeType: string;
  durationMs: number | null;
  /** Decoded audio peaks (0..1, ~25/s) for waveform display. */
  waveform: number[] | null;
  createdAt: Date;
};

export type AssetDTO = {
  id: string;
  projectId: string;
  kind: AssetKind;
  origin: 'upload' | 'generated';
  name: string;
  mimeType: string;
  durationMs: number | null;
  createdAt: string;
};

/**
 * Mentions are stored in the prompt as `@[logo.png](asset:<id>)`. The ID is
 * what counts, so renaming an asset never breaks a prompt.
 */
export const ASSET_MENTION_PATTERN = /@\[([^\]]+)\]\(asset:([0-9a-fA-F-]{36})\)/g;

export const parseAssetMentions = (prompt: string): { name: string; id: string }[] => {
  const mentions: { name: string; id: string }[] = [];
  for (const match of prompt.matchAll(ASSET_MENTION_PATTERN)) {
    const name = match[1];
    const id = match[2];
    if (name != null && id != null) mentions.push({ name, id });
  }
  return mentions;
};

/** Uploads accepted at first: WAV, MP3, M4A and OGG audio, common raster images, MP4/WebM video, WOFF2 fonts. SVG is rejected. */
export const ALLOWED_UPLOAD_TYPES: ReadonlyMap<string, AssetKind> = new Map([
  ['audio/wav', 'audio'],
  ['audio/x-wav', 'audio'],
  ['audio/mpeg', 'audio'],
  ['audio/mp4', 'audio'],
  ['audio/aac', 'audio'],
  ['audio/ogg', 'audio'],
  ['application/ogg', 'audio'],
  ['image/png', 'image'],
  ['image/jpeg', 'image'],
  ['image/webp', 'image'],
  ['image/gif', 'image'],
  ['video/mp4', 'video'],
  ['video/webm', 'video'],
  ['font/woff2', 'font'],
]);

export const EXTENSION_BY_MIME: ReadonlyMap<string, string> = new Map([
  ['audio/wav', 'wav'],
  ['audio/x-wav', 'wav'],
  ['audio/mpeg', 'mp3'],
  ['audio/mp4', 'm4a'],
  ['audio/aac', 'm4a'],
  ['audio/ogg', 'ogg'],
  ['application/ogg', 'ogg'],
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
  ['video/mp4', 'mp4'],
  ['video/webm', 'webm'],
  ['font/woff2', 'woff2'],
]);

export const kindForMime = (mimeType: string): AssetKind => {
  const kind = ALLOWED_UPLOAD_TYPES.get(mimeType);
  if (!kind) throw new BadRequestError(`Files of type ${mimeType} are not supported.`);
  return kind;
};

export const extensionForMime = (mimeType: string): string => {
  const ext = EXTENSION_BY_MIME.get(mimeType);
  if (!ext) throw new BadRequestError(`Files of type ${mimeType} are not supported.`);
  return ext;
};
