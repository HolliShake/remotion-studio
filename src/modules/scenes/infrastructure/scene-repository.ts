import { and, asc, eq, getTableColumns, inArray } from 'drizzle-orm';
import type { Db } from '@/server/db/db';
import { project, scene, track, trackItem, type Scene } from '@/server/db/schema';
import type { Actor } from '@/shared/types';
import type { SceneEntity } from '../domain/scene';
import type { CreateSceneInput, ScenePatch, SceneRepository } from '../application/ports';

const toEntity = (row: Scene): SceneEntity => ({
  id: row.id,
  projectId: row.projectId,
  title: row.title,
  description: row.description,
  slug: row.slug,
  position: row.position,
  fps: row.fps,
  width: row.width,
  height: row.height,
  durationInFrames: row.durationInFrames,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export const createSceneRepository = (db: Db): SceneRepository => ({
  async create(input: CreateSceneInput) {
    const row = await db
      .insert(scene)
      .values({
        projectId: input.projectId,
        title: input.title,
        description: input.description,
        slug: input.slug,
        position: input.position,
        fps: input.fps,
        width: input.width,
        height: input.height,
        durationInFrames: input.durationInFrames,
      })
      .returning()
      .get();
    if (!row) throw new Error('Failed to create the scene.');
    return toEntity(row);
  },

  async findByIdForUser(actor: Actor, sceneId: string) {
    const row = await db
      .select(getTableColumns(scene))
      .from(scene)
      .innerJoin(project, eq(scene.projectId, project.id))
      .where(and(eq(scene.id, sceneId), eq(project.userId, actor.userId)))
      .get();
    return row ? toEntity(row) : undefined;
  },

  async findBySlugForUser(actor: Actor, projectId: string, slug: string) {
    const row = await db
      .select(getTableColumns(scene))
      .from(scene)
      .innerJoin(project, eq(scene.projectId, project.id))
      .where(
        and(eq(scene.slug, slug), eq(scene.projectId, projectId), eq(project.userId, actor.userId)),
      )
      .get();
    return row ? toEntity(row) : undefined;
  },

  async listByProjectForUser(actor: Actor, projectId: string) {
    const rows = await db
      .select(getTableColumns(scene))
      .from(scene)
      .innerJoin(project, eq(scene.projectId, project.id))
      .where(and(eq(scene.projectId, projectId), eq(project.userId, actor.userId)))
      .orderBy(asc(scene.position));
    return rows.map(toEntity);
  },

  async update(actor: Actor, sceneId: string, patch: ScenePatch) {
    // Scope through the owning project: only scenes of the actor's projects.
    const ownedProjectIds = db
      .select({ id: project.id })
      .from(project)
      .where(eq(project.userId, actor.userId));
    await db
      .update(scene)
      .set(patch)
      .where(and(eq(scene.id, sceneId), inArray(scene.projectId, ownedProjectIds)));
  },

  async delete(actor: Actor, sceneId: string) {
    const owned = await db
      .select({ sceneId: scene.id })
      .from(scene)
      .innerJoin(project, eq(scene.projectId, project.id))
      .where(and(eq(scene.id, sceneId), eq(project.userId, actor.userId)))
      .get();
    if (owned) {
      await db.delete(scene).where(eq(scene.id, sceneId));
    }
  },

  async referenceEdgesForUser(actor: Actor, projectId: string) {
    const rows = await db
      .select({ sceneId: trackItem.refSceneId, parentSceneId: scene.id })
      .from(trackItem)
      .innerJoin(track, eq(trackItem.trackId, track.id))
      .innerJoin(scene, eq(track.sceneId, scene.id))
      .innerJoin(project, eq(scene.projectId, project.id))
      .where(and(eq(scene.projectId, projectId), eq(project.userId, actor.userId)));
    const edges = new Map<string, string[]>();
    for (const row of rows) {
      if (!row.sceneId) continue;
      const bucket = edges.get(row.parentSceneId) ?? [];
      bucket.push(row.sceneId);
      edges.set(row.parentSceneId, bucket);
    }
    return edges;
  },

  async usagesOfScene(actor: Actor, projectId: string, refSceneId: string) {
    const rows = await db
      .select({ itemId: trackItem.id })
      .from(trackItem)
      .innerJoin(track, eq(trackItem.trackId, track.id))
      .innerJoin(scene, eq(track.sceneId, scene.id))
      .innerJoin(project, eq(scene.projectId, project.id))
      .where(
        and(
          eq(trackItem.refSceneId, refSceneId),
          eq(scene.projectId, projectId),
          eq(project.userId, actor.userId),
        ),
      );
    return rows.map((row) => row.itemId);
  },
});
