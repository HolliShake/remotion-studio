import { Session } from 'better-sse';
import { getContainer } from '@/server/container';
import { getSession } from '@/server/session';
import { UnauthorizedError } from '@/shared/errors';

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

  const terminal = new Set(['succeeded', 'failed', 'cancelled']);
  const poll = async (): Promise<void> => {
    while (sse.isConnected) {
      const events = await container.events.readAfter(jobId, afterSeq);
      for (const event of events) {
        afterSeq = event.seq;
        sse.push(JSON.stringify(event.data), 'message', String(event.seq));
      }
      const status = await container.events.getStatus(jobId);
      if (status && terminal.has(status)) {
        sse.push(JSON.stringify({ type: 'eos', status }), 'message', String(afterSeq));
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  };
  void poll();

  return sse.getResponse();
}
