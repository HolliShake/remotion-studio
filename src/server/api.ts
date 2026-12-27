import { createZodRoute, type MiddlewareFunction } from 'next-zod-route';
import { env } from '@/env';
import { DomainError, isDomainError, UnauthorizedError } from '@/shared/errors';
import type { Actor } from '@/shared/types';
import { getSession } from './session';

/**
 * Extracts the actor the middleware injected into the route context.
 * Throws when the session check did not run (defensive).
 */
export const actorOf = (context: { ctx: unknown }): Actor => {
  const { userId } = (context.ctx ?? {}) as { userId?: string };
  if (typeof userId !== 'string' || userId.length === 0) {
    throw new UnauthorizedError();
  }
  return { userId };
};

const allowedOrigins = (): Set<string> => {
  const origins = new Set<string>([env.BETTER_AUTH_URL]);
  try {
    origins.add(new URL(env.BETTER_AUTH_URL).origin);
  } catch {
    // ignore malformed configured URL
  }
  return origins;
};

/**
 * Every API route validates the session with Better Auth and passes
 * `userId` into the command or query. State-changing methods also check the
 * Origin header, because these routes can write files.
 */
const sessionAndOrigin: MiddlewareFunction = async ({ next, request }) => {
  const session = await getSession();
  if (!session) {
    return Response.json(
      { error: 'UNAUTHORIZED', message: 'You must be signed in.' },
      { status: 401 },
    );
  }

  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    const origin = request.headers.get('origin');
    if (origin && !allowedOrigins().has(origin)) {
      return Response.json(
        { error: 'FORBIDDEN', message: 'The request origin is not allowed.' },
        { status: 403 },
      );
    }
  }

  return next({ ctx: { userId: session.userId, userName: session.name } });
};

/**
 * Maps thrown errors to HTTP responses. next-zod-route catches handler
 * errors internally, so this must be passed as `handleServerError` — a
 * try/catch around `next()` in the middleware never sees them.
 */
const handleServerError = (error: unknown): Response => {
  if (isDomainError(error)) {
    return Response.json(
      {
        error: error.code,
        message: error.message,
        ...(error instanceof DomainError && 'issues' in error && error.issues
          ? { issues: error.issues }
          : {}),
      },
      { status: error.status },
    );
  }
  console.error(error);
  return Response.json({ error: 'INTERNAL', message: 'Something went wrong.' }, { status: 500 });
};

/** A route builder that requires a session and maps DomainErrors to HTTP. */
export const apiRoute = () => createZodRoute({ handleServerError }).use(sessionAndOrigin);
