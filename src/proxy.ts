import { NextResponse, type NextRequest } from 'next/server';

const PUBLIC_PATHS = ['/sign-in', '/sign-up', '/api/auth', '/p'];

/**
 * `/p/*` is the preview origin. When the app is deployed behind a single
 * origin (PREVIEW_PROXY=1 in next.config.ts) the preview server is reached
 * through a rewrite, so its requests arrive here. They never rely on the
 * session cookie — the preview server enforces its own signed token — so
 * let them pass through to the rewrite.
 */

/**
 * Only checks that a session cookie exists, to redirect visitors to
 * /sign-in. This is not the security check — every page, route and server
 * action validates the session with `auth.api.getSession` and scopes by
 * owner.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return NextResponse.next();
  }
  // API routes answer for themselves with a proper 401 JSON response.
  if (pathname.startsWith('/api/')) {
    return NextResponse.next();
  }
  const sessionCookie = request.cookies.get('better-auth.session_token');
  if (!sessionCookie) {
    const url = request.nextUrl.clone();
    url.pathname = '/sign-in';
    url.search = pathname !== '/' ? `?next=${encodeURIComponent(pathname)}` : '';
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  // API routes are excluded on purpose: when the proxy runs for a request,
  // Next.js buffers the body in memory and truncates it above
  // experimental.proxyClientMaxBodySize (10 MB). The routes authenticate and
  // scope by owner themselves, and the MCP endpoint receives base64 uploads
  // up to MAX_UPLOAD_MB.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api/).*)'],
};
