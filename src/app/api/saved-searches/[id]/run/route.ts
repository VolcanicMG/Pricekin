import { productIdOr404 as uuidOr404 } from '@/lib/deals/product';
import { query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { route } from '@/lib/http/route';
import { runSavedSearch, type DueSearch } from '@/lib/savedSearch/run';

const RUN_NOW_MS = 45_000;

/** Runs the caller's saved search now (404 unless owned), within a 45 s deadline. */
export const POST = route({ auth: 'user', rate: 'expensive' }, async (_req, ctx) => {
  const [s] = await query<DueSearch>('select id, user_id, q, max_cents, ai_discovery from saved_searches where id = $1 and user_id = $2', [uuidOr404(ctx.params.id), ctx.session.userId]);
  if (!s) throw new HttpError('not_found');
  // v0.17: discovery checks pages in this process; an aborted run stays due (L2-1)
  return runSavedSearch(s, AbortSignal.timeout(RUN_NOW_MS));
});
