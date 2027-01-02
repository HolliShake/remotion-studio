import type { NextConfig } from 'next';

const previewOrigin = process.env.PREVIEW_ORIGIN ?? 'http://localhost:3057';

/**
 * Single-origin deploy mode (ZCode Sites & any proxy that exposes only one
 * port): build standalone output and rewrite the preview origin's /p/* paths
 * to the worker's preview server on 127.0.0.1. The client gets relative
 * preview URLs by setting PREVIEW_ORIGIN='' at build time.
 */
const previewProxy = process.env.PREVIEW_PROXY === '1';
const standaloneBuild = process.env.REMOTIONSTUDIO_STANDALONE_BUILD === '1';

const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  {
    key: 'Content-Security-Policy',
    value: [
      "default-src 'self'",
      `frame-src 'self' ${previewOrigin}`,
      `media-src 'self' blob: ${previewOrigin}`,
      `img-src 'self' data: blob: ${previewOrigin}`,
      // Monaco is loaded from its CDN; Next.js injects inline bootstrap scripts.
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net",
      "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
      "font-src 'self' data: https://cdn.jsdelivr.net",
      "connect-src 'self' https://cdn.jsdelivr.net",
      "worker-src 'self' blob:",
      "frame-ancestors 'self'",
    ].join('; '),
  },
];

/**
 * The preview origin's pages are embedded in the studio's iframe. Directly
 * served they are a separate origin and X-Frame-Options: DENY never applies
 * to them; when proxied behind this app (PREVIEW_PROXY=1) they must allow
 * same-origin framing or the browser refuses the iframe.
 */
const previewFrameHeaders = [
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  ...(previewProxy || standaloneBuild ? { output: 'standalone' as const } : {}),
  serverExternalPackages: [
    'better-sqlite3',
    'better-sse',
    'simple-git',
    'esbuild',
    'pino',
    // Its drizzle migrations live next to its module file, resolved via
    // import.meta.url — bundling it into server chunks breaks them.
    'liteque',
    '@github/copilot-sdk',
  ],
  async rewrites() {
    if (!previewProxy) return [];
    return [
      {
        source: '/p/:path*',
        destination: `http://localhost:${process.env.PREVIEW_PORT ?? '3057'}/p/:path*`,
      },
    ];
  },
  async headers() {
    return [
      ...(previewProxy ? [{ source: '/p/:path*', headers: previewFrameHeaders }] : []),
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
