import { Session } from 'better-sse';
import { getContainer } from '@/server/container';
import { getSession } from '@/server/session';
import { UnauthorizedError } from '@/shared/errors';

/** Live, resumable operational events for every job owned by this project. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await params;
  const session = await getSession();
  if (!session) throw new UnauthorizedError();

  const container = getContainer();
  const actor = { userId: session.userId };
  const project = await container.queries.getProject(actor, projectId).catch(() => null);
  if (!project) {
    return Response.json({ error: 'NOT_FOUND', message: 'Project not found.' }, { status: 404 });
  }

  const sse = new Session(request, { keepAlive: 15000 });
  const hasResumeId = Number.isFinite(Number.parseInt(sse.lastId, 10));
  let afterSeq = Number.parseInt(sse.lastId, 10);
  if (!Number.isFinite(afterSeq) || afterSeq < 0) afterSeq = 0;
  if (!hasResumeId) {
    // A fresh connection starts at the most recent events, not at the
    // project's oldest: the feed must show what is happening NOW.
    const latest = await container.events.latestSeq(projectId);
    afterSeq = Math.max(0, latest - 199);
  }

  // better-sse only flips `isConnected` inside initialize() on setImmediate
  // after construction — a `while (sse.isConnected)` loop started in the same
  // tick exits before the session ever connects. Wait for the event first.
  const connected = new Promise<void>((resolve) => {
    if (sse.isConnected) resolve();
    else sse.once('connected', () => resolve());
  });

  const poll = async (): Promise<void> => {
    await connected;
    while (sse.isConnected) {
      try {
        const events = await container.events.readProjectAfter(projectId, afterSeq);
        for (const event of events) {
          afterSeq = event.seq;
          const eventSceneId =
            typeof event.data.sceneId === 'string'
              ? event.data.sceneId
              : typeof event.payload.sceneId === 'string'
                ? event.payload.sceneId
                : null;
          const eventItemId =
            typeof event.data.itemId === 'string'
              ? event.data.itemId
              : typeof event.payload.itemId === 'string'
                ? event.payload.itemId
                : null;
          // better-sse serializes non-strings with JSON.stringify itself —
          // passing a pre-stringified payload would double-encode it.
          sse.push(
            {
              ...event.data,
              jobId: event.jobId,
              jobKind: event.kind,
              sceneId: eventSceneId,
              itemId: eventItemId,
              occurredAt: event.createdAt.toISOString(),
            },
            'message',
            String(event.seq),
          );
        }
      } catch {
        // A failed poll (e.g. a busy SQLite file) must never kill the stream:
        // keep the poll loop alive so the activity feed recovers by itself.
        try {
          sse.push(
            { type: 'activity-error', message: 'Reading job events failed; retrying…' },
            'message',
          );
        } catch {
          // The session died while reporting the hiccup; the loop exits below.
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  };
  void poll();

  return sse.getResponse();
}
