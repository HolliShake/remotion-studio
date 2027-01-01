import { apiRoute } from '@/server/api';
import { getContainer } from '@/server/container';

/** Which speech provider the studio uses and whether it is ready. */
export const GET = apiRoute().handler(async (_request, _context) =>
  getContainer().commands.speechStatus(),
);
