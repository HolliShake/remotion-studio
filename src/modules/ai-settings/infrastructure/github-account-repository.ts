import { and, eq } from 'drizzle-orm';
import type { Db } from '@/server/db/db';
import { account } from '@/server/db/schema';
import type { GithubAccountStore } from '../application/ports';

/**
 * Reads the GitHub row of Better Auth's `account` table. The OAuth access
 * token stored there is what connects Copilot automatically — GitHub-login
 * users never paste a token.
 */
export const createGithubAccountStore = (db: Db): GithubAccountStore => ({
  async findByUser(userId) {
    const row = await db
      .select({ accessToken: account.accessToken })
      .from(account)
      .where(and(eq(account.userId, userId), eq(account.providerId, 'github')))
      .get();
    return row ? { userId, accessToken: row.accessToken } : undefined;
  },
});
