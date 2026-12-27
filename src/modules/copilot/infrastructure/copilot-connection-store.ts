import { eq } from 'drizzle-orm';
import type { Db } from '@/server/db/db';
import { copilotConnection, type CopilotConnection } from '@/server/db/schema';
import { decryptToken } from './copilot-token-cipher';
import type { CopilotConnectionStore, StoredCopilotConnection } from '../application/ports';

const toStored = (row: CopilotConnection): StoredCopilotConnection => ({
  userId: row.userId,
  login: row.login,
  modelId: row.modelId,
  decryptToken() {
    return decryptToken(row.tokenEncrypted);
  },
});

export const createCopilotConnectionStore = (db: Db): CopilotConnectionStore => ({
  async findByUser(userId) {
    const row = await db
      .select()
      .from(copilotConnection)
      .where(eq(copilotConnection.userId, userId))
      .get();
    return row ? toStored(row) : undefined;
  },

  async save(input) {
    await db
      .insert(copilotConnection)
      .values(input)
      .onConflictDoUpdate({
        target: copilotConnection.userId,
        set: {
          tokenEncrypted: input.tokenEncrypted,
          login: input.login,
          modelId: input.modelId,
          updatedAt: new Date(),
        },
      });
  },

  async setModel(userId, modelId) {
    await db
      .update(copilotConnection)
      .set({ modelId, updatedAt: new Date() })
      .where(eq(copilotConnection.userId, userId));
  },

  async delete(userId) {
    await db.delete(copilotConnection).where(eq(copilotConnection.userId, userId));
  },
});

/** Raw row access for the worker's runtime resolution (server-side only). */
export const readCopilotToken = (row: StoredCopilotConnection): string => row.decryptToken();
