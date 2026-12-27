import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { env } from '@/env';

/**
 * AES-256-GCM encryption for stored GitHub tokens. The key is derived from
 * BETTER_AUTH_SECRET, so a leaked database alone does not leak tokens and
 * rotating the secret invalidates old ciphertexts.
 *
 * Format: v1:<iv base64url>:<authTag base64url>:<ciphertext base64url>
 */
const deriveKey = (): Buffer => createHash('sha256').update(env.BETTER_AUTH_SECRET).digest();

export const encryptToken = (token: string): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
};

export const decryptToken = (encrypted: string): string => {
  const [version, ivPart, tagPart, dataPart] = encrypted.split(':');
  if (version !== 'v1' || ivPart === undefined || tagPart === undefined || dataPart === undefined) {
    throw new Error('The stored token is malformed.');
  }
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(), Buffer.from(ivPart, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(dataPart, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
};
