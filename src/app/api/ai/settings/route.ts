import { actorOf, apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';
import { env } from '@/env';

/** One shape for the whole login-method policy (GitHub/Copilot vs custom). */
export const GET = apiRoute().handler(async (_request, context) => {
  const settings = await getContainer().queries.getAiSettings(
    { userId: actorOf(context).userId },
    Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
  );
  return settings;
});
