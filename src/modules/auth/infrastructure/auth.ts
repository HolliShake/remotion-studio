import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { nextCookies } from 'better-auth/next-js';
import { eq } from 'drizzle-orm';
import { env } from '@/env';
import { getDatabase } from '@/server/db/db';
import { user } from '@/server/db/schema';

const { db } = getDatabase();

/**
 * Better Auth rejects cross-origin POSTs whose Origin is not trusted. In local
 * development the same app is reached through several equivalent hostnames
 * (localhost vs 127.0.0.1, either port), so trust the configured URL plus its
 * localhost/127.0.0.1 mirror. Production deployments set BETTER_AUTH_URL to
 * their real origin and only that origin (plus its mirror) is trusted.
 */
const appTrustedOrigins = (base: string): string[] => {
  const url = new URL(base);
  const hostname = url.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
  return [
    url.origin,
    new URL(`${url.protocol}//${hostname}${url.port ? `:${url.port}` : ''}`).origin,
  ];
};

export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: 'sqlite' }),
  socialProviders:
    env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
      ? {
          // Signing in with GitHub is how users unlock Copilot: the OAuth
          // access token stored in the account row powers the Copilot
          // runtime without any manual connect step.
          github: {
            clientId: env.GITHUB_CLIENT_ID,
            clientSecret: env.GITHUB_CLIENT_SECRET,
          },
        }
      : {},
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 10,
  },
  session: {
    expiresIn: 60 * 60 * 24 * 7, // one week
    updateAge: 60 * 60 * 24,
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 50,
  },
  trustedOrigins: appTrustedOrigins(env.BETTER_AUTH_URL),
  baseURL: env.BETTER_AUTH_URL,
  advanced: {
    // Sign-in and sign-up are the only POST origins this app serves.
    useCookiePrefix: true,
    disableCSRFCheck: false,
  },
  databaseHooks: {
    user: {
      create: {
        before: async (newUser) => {
          // ALLOW_SIGNUP=false closes registration; the operator account can
          // be created first, then the flag flipped.
          if (!env.ALLOW_SIGNUP) {
            return false;
          }
          return { data: newUser };
        },
      },
    },
  },
  plugins: [nextCookies()],
});

/** Number of registered users (used by the sign-up page to explain a closed registration). */
export const countUsers = async (): Promise<number> => {
  const rows = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.emailVerified, true))
    .limit(1_000_000);
  return rows.length;
};
