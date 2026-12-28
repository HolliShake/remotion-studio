import { Session } from 'better-sse';
import { getContainer } from '@/server/container';
import { getSession } from '@/server/session';
import { UnauthorizedError } from '@/shared/errors';
import { maxJobAttempts } from '@/server/jobs/attempts';

/**
 * Server-sent events for a job's progress, resuming from Last-Event-ID.
 * Ownership is checked (job → project → owner) before the stream starts.
 */
export async function GET(request: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const session = await getSession();
  if (!session) throw new UnauthorizedError();

  const container = getContainer();
  const job = await container.queries.getJob({ userId: session.userId }, jobId).catch(() => null);
  if (!job) {
    return Response.json({ error: 'NOT_FOUND', message: 'Job not found.' }, { status: 404 });
  }
  const sse = new Session(request, { keepAlive: 15000 });

  // The client reconnects with Last-Event-ID; better-sse surfaces it as lastId.
  let afterSeq = Number.parseInt(sse.lastId, 10);
  if (!Number.isFinite(afterSeq) || afterSeq < 0) afterSeq = 0;

  // better-sse only flips `isConnected` on setImmediate after construction, so
  // a poll loop started in the same tick would exit before it ever connects.
  const connected = new Promise<void>((resolve) => {
    if (sse.isConnected) resolve();
    else sse.once('connected', () => resolve());
  });

  const terminal = new Set(['succeeded', 'failed', 'cancelled']);
  const poll = async (): Promise<void> => {
    await connected;
    while (sse.isConnected) {
      try {
        const events = await container.events.readAfter(jobId, afterSeq);
        for (const event of events) {
          afterSeq = event.seq;
          // better-sse serializes objects with JSON.stringify itself — passing
          // a pre-stringified payload would double-encode it.
          sse.push(event.data, 'message', String(event.seq));
        }
        const state = await container.events.getState(jobId);
        const status = state?.status;
        // A failed job within its attempt budget is retried automatically —
        // that failure is a checkpoint, not the end of the stream. Only a
        // final outcome (success, cancellation, or a quarantined poison
        // pill) ends it.
        const final =
          status === 'succeeded' ||
          status === 'cancelled' ||
          (status === 'failed' && (state?.attempts ?? 0) >= maxJobAttempts());
        if (status && terminal.has(status) && final) {
          sse.push({ type: 'eos', status }, 'message', String(afterSeq));
          return;
        }
      } catch {
        // A failed poll must never kill the stream; retry on the next tick.
        try {
          sse.push(
            { type: 'activity-error', message: 'Reading job events failed; retrying…' },
            'message',
          );
        } catch {
          // The session itself died; the while condition exits the loop.
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  };
  void poll();

  return sse.getResponse();
}
