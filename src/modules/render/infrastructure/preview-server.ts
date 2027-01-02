import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { env } from '@/env';
import { logger } from '@/server/logger';
import { tokenFromReferer, verifyPreviewToken } from '@/server/signed-url';

export interface PreviewSceneLookup {
  /** sceneId → project + slug; used to locate the built bundle. */
  resolveScene(
    sceneId: string,
  ): Promise<{ projectId: string; projectAbsPath: string; slug: string } | undefined>;
  /** projectId → project folder, for the asset mount. */
  resolveProject(projectId: string): Promise<{ projectAbsPath: string } | undefined>;
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
};

const send = (
  res: http.ServerResponse,
  status: number,
  body: Buffer | string,
  type: string,
  headers: Record<string, string> = {},
): void => {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': env.BETTER_AUTH_URL,
    ...headers,
  });
  res.end(body);
};

const notFound = (res: http.ServerResponse): void => send(res, 404, 'Not found.', 'text/plain');
const forbidden = (res: http.ServerResponse): void => send(res, 403, 'Forbidden.', 'text/plain');

/**
 * The preview iframe is sandboxed (opaque origin), so its subresource
 * requests — bundle.js, assets — send no usable Referer and carry no token
 * of their own. When index.html is served with a valid ?t, a short-lived
 * cookie scoped to the project's /p/<projectId> path lets those subresources
 * authenticate; see tokenForRequest.
 */
const PREVIEW_COOKIE = 'preview-token';

const cookieForProject = (cookieHeader: string | undefined, projectId: string): string | null => {
  if (!cookieHeader) return null;
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${PREVIEW_COOKIE}=([^;]+)`));
  if (!match) return null;
  const value = decodeURIComponent(match[1] ?? '');
  const separator = value.indexOf(':');
  if (separator < 0) return null;
  const [cookieProject, token] = [value.slice(0, separator), value.slice(separator + 1)];
  return cookieProject === projectId ? token : null;
};

/** Token from the query string, the scoped cookie, or the Referer. */
const tokenForRequest = (url: URL, req: http.IncomingMessage, projectId: string): string | null =>
  url.searchParams.get('t') ??
  cookieForProject(req.headers.cookie, projectId) ??
  tokenFromReferer(req.headers.referer);

/**
 * The separate preview origin: serves sandboxed scene bundles and project
 * assets with CORS headers. Every request needs a valid signed token — in
 * the query string, in the scoped preview cookie, or in the Referer of the
 * bundle page that loaded them.
 */
export const startPreviewServer = (
  lookup: PreviewSceneLookup,
  port = env.PREVIEW_PORT,
): Promise<http.Server> =>
  new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
        if (url.pathname === '/healthz') {
          send(res, 200, 'ok', 'text/plain');
          return;
        }

        // /p/<sceneId>/index.html | bundle.js  (?t=<token>)
        const sceneMatch = url.pathname.match(
          /^\/p\/([0-9a-fA-F-]{36})\/(index\.html|bundle\.js)$/,
        );
        if (sceneMatch) {
          const sceneId = sceneMatch[1] ?? '';
          const file = sceneMatch[2] ?? 'index.html';
          if (sceneId.length === 0) return notFound(res);
          const scene = await lookup.resolveScene(sceneId);
          if (!scene) return notFound(res);
          const queryToken = url.searchParams.get('t');
          if (
            !verifyPreviewToken(
              scene.projectId,
              queryToken ?? tokenForRequest(url, req, scene.projectId),
            )
          ) {
            return forbidden(res);
          }
          const content = await fs
            .readFile(path.join(scene.projectAbsPath, '.preview', sceneId, file))
            .catch(() => undefined);
          if (!content) return notFound(res);
          // Drop the subresource cookie when the page itself carried the token.
          // Scoped to /p/ (the bundle lives under /p/<sceneId>, not the
          // project path); the cookie's value is bound to the project, so a
          // cookie minted for one project never validates for another.
          const setCookie: Record<string, string> = {};
          if (file === 'index.html' && queryToken) {
            setCookie['Set-Cookie'] =
              `${PREVIEW_COOKIE}=${encodeURIComponent(`${scene.projectId}:${queryToken}`)}; Path=/p/; HttpOnly; SameSite=Lax; Max-Age=3600`;
          }
          send(
            res,
            200,
            content,
            CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
            setCookie,
          );
          return;
        }

        // /p/<projectId>/assets/<file…>  (token in ?t= or the bundle page Referer)
        const assetMatch = url.pathname.match(/^\/p\/([0-9a-fA-F-]{36})\/assets\/(.+)$/);
        if (assetMatch) {
          const projectId = assetMatch[1] ?? '';
          const file = assetMatch[2] ?? '';
          if (projectId.length === 0 || file.length === 0) return notFound(res);
          const project = await lookup.resolveProject(projectId);
          if (!project) return notFound(res);
          const token = tokenForRequest(url, req, projectId);
          if (!verifyPreviewToken(projectId, token)) return forbidden(res);
          const relative = path.normalize(file);
          if (relative.startsWith('..') || path.isAbsolute(relative) || relative.length === 0) {
            return forbidden(res);
          }
          const abs = path.join(project.projectAbsPath, 'assets', relative);
          if (!path.resolve(abs).startsWith(path.resolve(project.projectAbsPath, 'assets'))) {
            return forbidden(res);
          }
          const content = await fs.readFile(abs).catch(() => undefined);
          if (!content) return notFound(res);
          send(res, 200, content, CONTENT_TYPES[path.extname(abs)] ?? 'application/octet-stream');
          return;
        }

        // /p/<projectId>/renders/<file>  (signed URL from download_render)
        const renderMatch = url.pathname.match(
          /^\/p\/([0-9a-fA-F-]{36})\/renders\/([A-Za-z0-9][A-Za-z0-9._-]*)$/,
        );
        if (renderMatch) {
          const projectId = renderMatch[1] ?? '';
          const file = renderMatch[2] ?? '';
          if (projectId.length === 0 || file.length === 0 || file.startsWith('.')) {
            return notFound(res);
          }
          const project = await lookup.resolveProject(projectId);
          if (!project) return notFound(res);
          if (!verifyPreviewToken(projectId, url.searchParams.get('t'))) return forbidden(res);
          const abs = path.join(project.projectAbsPath, 'renders', file);
          if (!path.resolve(abs).startsWith(path.resolve(project.projectAbsPath, 'renders'))) {
            return forbidden(res);
          }
          const content = await fs.readFile(abs).catch(() => undefined);
          if (!content) return notFound(res);
          send(res, 200, content, CONTENT_TYPES[path.extname(abs)] ?? 'application/octet-stream');
          return;
        }

        notFound(res);
      } catch (error) {
        logger.error({ error }, 'preview server error');
        if (!res.headersSent) notFound(res);
      }
    });

    server.listen(port, '127.0.0.1', () => {
      logger.info({ port }, 'preview origin listening');
      resolve(server);
    });
  });
