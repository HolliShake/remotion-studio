import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import type { Db } from '@/server/db/db';
import { mcpToken, providerConfig, type McpToken, type ProviderConfig } from '@/server/db/schema';
import type {
  McpTokenStore,
  ProviderConfigStore,
  StoredMcpToken,
  StoredProviderConfig,
  TokenCipher,
} from '../application/ports';

const toStoredProvider =
  (cipher: TokenCipher) =>
  (row: ProviderConfig): StoredProviderConfig => ({
    userId: row.userId,
    provider: row.provider,
    model: row.model,
    decryptKey() {
      // Same AES-256-GCM envelope as Copilot tokens; decrypted right before
      // use and never leaves the server.
      return cipher.decrypt(row.apiKeyEncrypted);
    },
  });

export const createProviderConfigStore = (db: Db, cipher: TokenCipher): ProviderConfigStore => {
  const toStored = toStoredProvider(cipher);
  return {
    async findByUser(userId) {
      const row = await db
        .select()
        .from(providerConfig)
        .where(eq(providerConfig.userId, userId))
        .get();
      return row ? toStored(row) : undefined;
    },

    async save(input) {
      await db
        .insert(providerConfig)
        .values(input)
        .onConflictDoUpdate({
          target: providerConfig.userId,
          set: {
            provider: input.provider,
            apiKeyEncrypted: input.apiKeyEncrypted,
            model: input.model,
            updatedAt: new Date(),
          },
        });
    },

    async setModel(userId, model) {
      await db
        .update(providerConfig)
        .set({ model, updatedAt: new Date() })
        .where(eq(providerConfig.userId, userId));
    },

    async delete(userId) {
      await db.delete(providerConfig).where(eq(providerConfig.userId, userId));
    },
  };
};

const toStoredToken = (row: McpToken): StoredMcpToken => ({ userId: row.userId, token: row.token });

export const createMcpTokenStore = (db: Db): McpTokenStore => ({
  async findActor(token) {
    const row = await db.select().from(mcpToken).where(eq(mcpToken.token, token)).get();
    return row ? { userId: row.userId } : undefined;
  },

  async findByUser(userId) {
    const row = await db.select().from(mcpToken).where(eq(mcpToken.userId, userId)).get();
    return row ? toStoredToken(row) : undefined;
  },

  async save(userId, token) {
    await db
      .insert(mcpToken)
      .values({ userId, token })
      .onConflictDoUpdate({ target: mcpToken.userId, set: { token, createdAt: new Date() } });
  },
});

/** A fresh MCP token: `mcp_<48 hex chars>` — shown once in the settings UI. */
export const generateMcpToken = (): string => `mcp_${randomBytes(24).toString('hex')}`;
