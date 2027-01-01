import { z } from 'zod';
import { getSession } from '@/server/session';
import { getContainer } from '@/server/container';
import { isDomainError } from '@/shared/errors';

const paramsSchema = z.object({ assetId: z.string() });

/**
 * Raw handler (not apiRoute) because it returns image bytes, not JSON.
 * Sessions are checked the same way as everywhere else.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ assetId: string }> },
): Promise<Response> {
  const session = await getSession();
  if (!session) {
    return Response.json(
      { error: 'UNAUTHORIZED', message: 'You must be signed in.' },
      { status: 401 },
    );
  }
  const params = paramsSchema.parse(await context.params);
  try {
    const { bytes, mimeType } = await getContainer().queries.getAssetContent(
      { userId: session.userId },
      params.assetId,
    );
    return new Response(bytes.buffer as ArrayBuffer, {
      headers: {
        'content-type': mimeType,
        'cache-control': 'private, max-age=86400',
      },
    });
  } catch (error) {
    if (isDomainError(error)) {
      return Response.json({ error: 'NOT_FOUND', message: error.message }, { status: 404 });
    }
    return Response.json({ error: 'INTERNAL', message: 'Something went wrong.' }, { status: 500 });
  }
}
