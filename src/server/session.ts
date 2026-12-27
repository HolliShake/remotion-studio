import 'server-only';
import { headers } from 'next/headers';
import type { Actor } from '@/shared/types';
import { UnauthorizedError } from '@/shared/errors';
import { auth } from '@/modules/auth/infrastructure/auth';

export type Session = {
  userId: string;
  name: string;
  email: string;
};

export const getSession = async (): Promise<Session | null> => {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) return null;
  return {
    userId: session.user.id,
    name: session.user.name,
    email: session.user.email,
  };
};

/**
 * Every page, route and server action validates the session with Better Auth
 * and passes `userId` into the command or query. `proxy.ts` only redirects;
 * this is the real check.
 */
export const requireSession = async (): Promise<Session> => {
  const session = await getSession();
  if (!session) throw new UnauthorizedError();
  return session;
};

export const requireActor = async (): Promise<Actor> => {
  const session = await requireSession();
  return { userId: session.userId };
};
