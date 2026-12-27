import { and, asc, eq, getTableColumns, inArray } from 'drizzle-orm';
import type { Db } from '@/server/db/db';
import { project, scene, track, type Track } from '@/server/db/schema';
import type { Actor } from '@/shared/types';
import type { TrackState } from '../domain/track';
import type { CreateTrackInput, TrackRepository } from '../application/ports';

const trackToState = (row: Track): TrackState => ({
  id: row.id,
  sceneId: row.sceneId,
  type: row.type,
  title: row.title,
  position: row.position,
  muted: row.muted,
  volume: row.volume,
  solo: row.solo,
  locked: row.locked,
  transition: row.transition,
});

export const createTrackRepository = (db: Db): TrackRepository => {
  /** All scenes of all projects owned by the actor. */
  const ownedScenes = (actor: Actor) => {
    const ownedProjects = db
      .select({ id: project.id })
      .from(project)
      .where(eq(project.userId, actor.userId));
    return db.select({ id: scene.id }).from(scene).where(inArray(scene.projectId, ownedProjects));
  };

  return {
    async create(input: CreateTrackInput) {
      const row = await db.insert(track).values(input).returning().get();
      if (!row) throw new Error('Failed to create the track.');
      return trackToState(row);
    },

    async findByIdForUser(actor, trackId) {
      const row = await db
        .select(getTableColumns(track))
        .from(track)
        .innerJoin(scene, eq(track.sceneId, scene.id))
        .innerJoin(project, eq(scene.projectId, project.id))
        .where(and(eq(track.id, trackId), eq(project.userId, actor.userId)))
        .get();
      return row ? trackToState(row) : undefined;
    },

    async listBySceneForUser(actor, sceneId) {
      const rows = await db
        .select(getTableColumns(track))
        .from(track)
        .innerJoin(scene, eq(track.sceneId, scene.id))
        .innerJoin(project, eq(scene.projectId, project.id))
        .where(and(eq(scene.id, sceneId), eq(project.userId, actor.userId)))
        .orderBy(asc(track.position));
      return rows.map(trackToState);
    },

    async update(actor, trackId, patch) {
      await db
        .update(track)
        .set(patch)
        .where(and(eq(track.id, trackId), inArray(track.sceneId, ownedScenes(actor))));
    },

    async delete(actor, trackId) {
      await db
        .delete(track)
        .where(and(eq(track.id, trackId), inArray(track.sceneId, ownedScenes(actor))));
    },
  };
};
