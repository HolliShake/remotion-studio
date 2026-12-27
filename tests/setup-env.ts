import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Each test file runs in its own fork with its own SQLite database and
 * workspace root, so no test state can leak between files.
 */
const sandbox = mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));

process.env.DATABASE_PATH = path.join(sandbox, 'data.db');
process.env.WORKSPACE_ROOT = path.join(sandbox, 'workspace');
process.env.BETTER_AUTH_SECRET = 'test-secret-that-is-at-least-32-chars';
process.env.BETTER_AUTH_URL = 'http://127.0.0.1:3000';
process.env.AGENT_RUNTIME = 'local';
process.env.LOG_LEVEL = 'fatal';

export const sandboxPath = (): string => sandbox;
