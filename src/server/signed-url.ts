import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '@/env';

/** Preview and render tokens live for one hour. */
export const PREVIEW_TOKEN_TTL_MS = 60 * 60 * 1000;

const PREVIEW_TTL_MS = PREVIEW_TOKEN_TTL_MS;

const signature = (projectId: string, expiresAt: number): string =>
  createHmac('sha256', env.BETTER_AUTH_SECRET)
    .update(`preview:${projectId}:${expiresAt}`)
    .digest('base64url');

/**
 * Short-lived signed URLs for the preview origin, bound to the project.
 * The preview origin does not receive the session cookie.
 */
export const signPreviewToken = (projectId: string, ttlMs = PREVIEW_TTL_MS): string => {
  const expiresAt = Date.now() + ttlMs;
  return `${expiresAt}.${signature(projectId, expiresAt)}`;
};

export const verifyPreviewToken = (projectId: string, token: string | null): boolean => {
  if (!token) return false;
  const [expiresAtRaw, sig] = token.split('.');
  if (!expiresAtRaw || !sig) return false;
  const expiresAt = Number(expiresAtRaw);
  if (!Number.isInteger(expiresAt) || expiresAt < Date.now()) return false;
  const expected = signature(projectId, expiresAt);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Extracts the token from a Referer query string (?t=…) of the bundle page. */
export const tokenFromReferer = (referer: string | undefined): string | null => {
  if (!referer) return null;
  try {
    return new URL(referer).searchParams.get('t');
  } catch {
    return null;
  }
};
