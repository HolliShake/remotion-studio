import { z } from 'zod';
import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

const paramsSchema = z.object({ assetId: z.string() });

/** Deleting a mentioned asset is blocked; the usage list explains why. */
export const DELETE = apiRoute()
  .params(paramsSchema)
  .handler(async (_request, context) => {
    const result = await getContainer().commands.deleteAsset(
      { userId: actorOf(context).userId },
      { assetId: context.params.assetId },
    );
    if (result.isErr()) throw result.error;
    return { ok: true };
  });
