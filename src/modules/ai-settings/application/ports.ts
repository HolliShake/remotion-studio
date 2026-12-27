import type { Actor } from '@/shared/types';

/** Encrypts provider API keys for at-rest storage (shared Copilot envelope). */
export interface TokenCipher {
  encrypt(token: string): string;
  decrypt(encrypted: string): string;
}
import type { AiProvider, ProviderModelDTO } from '../domain/ai-settings';

/** The GitHub account a user signed in with (Better Auth `account` row). */
export interface GithubAccount {
  userId: string;
  /** The OAuth access token; this is what unlocks Copilot automatically. */
  accessToken: string | null;
}

export interface GithubAccountStore {
  findByUser(userId: string): Promise<GithubAccount | undefined>;
}

export interface StoredProviderConfig {
  userId: string;
  provider: AiProvider;
  model: string | null;
  /** Decrypts the stored key; server-side only, right before use. */
  decryptKey(): string;
}

export interface ProviderConfigStore {
  findByUser(userId: string): Promise<StoredProviderConfig | undefined>;
  save(input: {
    userId: string;
    provider: AiProvider;
    apiKeyEncrypted: string;
    model: string;
  }): Promise<void>;
  setModel(userId: string, model: string): Promise<void>;
  delete(userId: string): Promise<void>;
}

export interface StoredMcpToken {
  userId: string;
  token: string;
}

export interface McpTokenStore {
  /** The actor that owns a token, or undefined when the token is unknown. */
  findActor(token: string): Promise<Actor | undefined>;
  findByUser(userId: string): Promise<StoredMcpToken | undefined>;
  /** Creates the token on first use and on regeneration. */
  save(userId: string, token: string): Promise<void>;
}

/** Lists a provider's models live with the user's own key. */
export interface ProviderModelLister {
  list(provider: AiProvider, apiKey: string): Promise<ProviderModelDTO[]>;
}
