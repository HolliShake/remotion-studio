import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';
import { BadRequestError } from '@/shared/errors';

const paramsSchema = z.object({ projectId: z.string() });

export const GET = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const assets = await getContainer().queries.listAssets(
      { userId: actorOf(context).userId },
      context.params.projectId,
    );
    return { assets };
  });

/**
 * Multipart upload: `file` field, validated by content (magic bytes).
 * next-zod-route parses multipart bodies into `context.body` itself; the
 * request stream is already consumed, so the File is read from there.
 */
export const POST = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const file = (context.body as { file?: unknown } | undefined)?.file;
    if (!(file instanceof File)) {
      throw new BadRequestError('A file field is required.');
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await getContainer().commands.uploadAsset(
      { userId: actorOf(context).userId },
      { projectId: context.params.projectId, bytes },
    );
    if (result.isErr()) throw result.error;
    return { assetId: result.value.assetId };
  });
