import { and, desc, eq, getTableColumns } from 'drizzle-orm';
import type { Db } from '@/server/db/db';
import { project, scene, type Project } from '@/server/db/schema';
import type { Actor } from '@/shared/types';
import type { ProjectEntity } from '../domain/project';
import type { CreateProjectInput, ProjectPatch, ProjectRepository } from '../application/ports';

const toEntity = (row: Project): ProjectEntity => ({
  id: row.id,
  userId: row.userId,
  name: row.name,
  description: row.description,
  prompt: row.prompt,
  projectAbsPath: row.projectAbsPath,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export const createProjectRepository = (
  db: Db,
): ProjectRepository & {
  countScenes(userId: string): Promise<Map<string, number>>;
} => ({
  async create(input: CreateProjectInput) {
    const row = await db
      .insert(project)
      .values({
        id: input.id,
        userId: input.userId,
        name: input.name,
        description: input.description,
        prompt: input.prompt ?? null,
        projectAbsPath: input.projectAbsPath,
      })
      .returning()
      .get();
    if (!row) throw new Error('Failed to create the project.');
    return toEntity(row);
  },

  async findByIdForUser(actor: Actor, projectId: string) {
    const row = await db
      .select(getTableColumns(project))
      .from(project)
      .where(and(eq(project.id, projectId), eq(project.userId, actor.userId)))
      .get();
    return row ? toEntity(row) : undefined;
  },

  async listByUser(userId: string) {
    const rows = await db
      .select(getTableColumns(project))
      .from(project)
      .where(eq(project.userId, userId))
      .orderBy(desc(project.updatedAt));
    return rows.map(toEntity);
  },

  async update(actor: Actor, projectId: string, patch: ProjectPatch) {
    await db
      .update(project)
      .set(patch)
      .where(and(eq(project.id, projectId), eq(project.userId, actor.userId)));
  },

  async delete(actor: Actor, projectId: string) {
    await db
      .delete(project)
      .where(and(eq(project.id, projectId), eq(project.userId, actor.userId)));
  },

  async countScenes(userId: string) {
    const rows = await db
      .select({ projectId: scene.projectId })
      .from(scene)
      .innerJoin(project, eq(scene.projectId, project.id))
      .where(eq(project.userId, userId));
    const counts = new Map<string, number>();
    for (const row of rows) {
      counts.set(row.projectId, (counts.get(row.projectId) ?? 0) + 1);
    }
    return counts;
  },
});
