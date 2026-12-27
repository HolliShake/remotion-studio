import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { env } from '@/env';
import * as schema from './schema';

export type StudioDatabase = ReturnType<typeof createDatabase>;

export type Db = ReturnType<typeof drizzle<typeof schema>>;

/**
 * Opens (and creates) the SQLite database with WAL mode and foreign keys
 * enabled on every connection, then applies pending Drizzle migrations.
 */
export const createDatabase = (databasePath: string) => {
  mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
  const sqlite = new Database(databasePath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: path.join(process.cwd(), 'drizzle') });
  return { db, sqlite };
};

let singleton: StudioDatabase | undefined;

/**
 * Process-wide default database (Next.js dev/server and the worker share the
 * same composition root). Tests create their own via `createDatabase`.
 */
export const getDatabase = (): StudioDatabase => {
  if (!singleton) {
    singleton = createDatabase(env.DATABASE_PATH);
  }
  return singleton;
};

export { schema };
