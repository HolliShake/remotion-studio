import type { CopilotModelDTO } from '../domain/copilot';

export interface StoredCopilotConnection {
  userId: string;
  login: string;
  modelId: string | null;
  /** Decrypts the stored token; server-side only, right before use. */
  decryptToken(): string;
}

export interface CopilotConnectionStore {
  findByUser(userId: string): Promise<StoredCopilotConnection | undefined>;
  save(input: {
    userId: string;
    login: string;
    tokenEncrypted: string;
    modelId: string | null;
  }): Promise<void>;
  setModel(userId: string, modelId: string | null): Promise<void>;
  delete(userId: string): Promise<void>;
}

/** Encrypts a GitHub token for at-rest storage. */
export interface CopilotTokenCipher {
  encrypt(token: string): string;
}

export interface CopilotTokenInspection {
  login: string;
  models: CopilotModelDTO[];
}

/**
 * Verifies a GitHub token against the Copilot runtime and returns the login
 * plus every model the token's subscription can use — discovered live.
 */
export interface CopilotTokenInspector {
  inspect(token: string): Promise<CopilotTokenInspection>;
}
