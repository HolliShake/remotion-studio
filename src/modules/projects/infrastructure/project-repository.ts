import { and, desc, eq, getTableColumns, inArray } from 'drizzle-orm';
import type { Db } from '@/server/db/db';
import {
  asset,
  job,
  jobEvent,
  project,
  scene,
  track,
  trackItem,
  trackItemAsset,
  type Project,
} from '@/server/db/schema';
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
    // Scene-reference and asset clips are `restrict` foreign keys, so the
    // project row alone cannot go first: remove every child in dependency
    // order, in one transaction, so a project with a Final Cut, asset clips
    // or job history can be deleted as cleanly as an empty one.
    const projectTracks = db
      .select({ id: track.id })
      .from(track)
      .innerJoin(scene, eq(track.sceneId, scene.id))
      .where(eq(scene.projectId, projectId));
    const projectItems = db
      .select({ id: trackItem.id })
      .from(trackItem)
      .where(inArray(trackItem.trackId, projectTracks));
    const projectJobs = db.select({ id: job.id }).from(job).where(eq(job.projectId, projectId));
    const projectScenes = db
      .select({ id: scene.id })
      .from(scene)
      .where(eq(scene.projectId, projectId));
    // better-sqlite3 is synchronous: the transaction body must not await.
    db.transaction((tx) => {
      tx.delete(trackItemAsset).where(inArray(trackItemAsset.trackItemId, projectItems)).run();
      tx.delete(trackItem).where(inArray(trackItem.trackId, projectTracks)).run();
      tx.delete(jobEvent).where(inArray(jobEvent.jobId, projectJobs)).run();
      tx.delete(job).where(eq(job.projectId, projectId)).run();
      tx.delete(track).where(inArray(track.sceneId, projectScenes)).run();
      tx.delete(scene).where(eq(scene.projectId, projectId)).run();
      tx.delete(asset).where(eq(asset.projectId, projectId)).run();
      tx.delete(project)
        .where(and(eq(project.id, projectId), eq(project.userId, actor.userId)))
        .run();
    });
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
