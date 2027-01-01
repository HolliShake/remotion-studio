import { createContainer } from '@/server/container';
import type { Db } from '@/server/db/db';
import { createFileWorkspace } from '@/modules/projects/infrastructure/file-workspace';

export const createTestFileWorkspace = () => createFileWorkspace();

export const createTestContainer = (db: Db) => createContainer(db);
